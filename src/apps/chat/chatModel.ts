import {pool} from "../../../db";
import type {PoolClient} from "pg";

export const MAX_CHAT_CONNECTIONS = 5;
export const CHAT_CONNECTION_LEASE_SECONDS = 60;
export const CHAT_EVENT_CHANNEL = "chat_cluster_events";

const CHAT_CAPACITY_LOCK_NAMESPACE = 1128354132;
const CHAT_CAPACITY_LOCK_ID = 1;

type ChatMessageRow = {
  id: string | number;
  username: string;
  message: string;
  created_at: Date | string;
};

export type ChatMessage = {
  id: string;
  username: string;
  message: string;
  createdAt: string;
};

const withCapacityLock = async <T>(
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query("BEGIN");
    transactionStarted = true;
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [
      CHAT_CAPACITY_LOCK_NAMESPACE,
      CHAT_CAPACITY_LOCK_ID,
    ]);

    const result = await operation(client);
    await client.query("COMMIT");
    transactionStarted = false;
    return result;
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("チャットDBトランザクションのロールバックに失敗しました", {
          name:
            rollbackError instanceof Error
              ? rollbackError.name
              : "UnknownError",
        });
      }
    }
    throw error;
  } finally {
    client.release();
  }
};

const notifyChatEvent = async (
  client: PoolClient,
  event: Record<string, string>,
): Promise<void> => {
  await client.query("SELECT pg_notify($1, $2)", [
    CHAT_EVENT_CHANNEL,
    JSON.stringify(event),
  ]);
};

const toChatMessage = (row: ChatMessageRow): ChatMessage => ({
  id: String(row.id),
  username: row.username,
  message: row.message,
  createdAt:
    row.created_at instanceof Date
      ? row.created_at.toISOString()
      : new Date(row.created_at).toISOString(),
});

export const findRecentChatMessages = async (): Promise<ChatMessage[]> => {
  const result = await pool.query<ChatMessageRow>(`
    SELECT id, username, message, created_at
    FROM chat_messages
    ORDER BY created_at DESC, id DESC
    LIMIT 20
  `);
  return result.rows.reverse().map(toChatMessage);
};

export const acquireChatConnection = async (
  instanceId: string,
  socketId: string,
): Promise<number | null> =>
  withCapacityLock(async (client) => {
    await client.query(
      "DELETE FROM chat_connections WHERE expires_at <= clock_timestamp()",
    );

    const existing = await client.query(
      `
        SELECT 1
        FROM chat_connections
        WHERE instance_id = $1 AND socket_id = $2
      `,
      [instanceId, socketId],
    );
    const countResult = await client.query<{count: string}>(
      `
        SELECT count(*)::text AS count
        FROM chat_connections
        WHERE expires_at > clock_timestamp()
      `,
    );
    const currentCount = Number(countResult.rows[0].count);

    if (existing.rows.length === 0 && currentCount >= MAX_CHAT_CONNECTIONS) {
      return null;
    }

    if (existing.rows.length === 0) {
      await client.query(
        `
          INSERT INTO chat_connections (instance_id, socket_id, expires_at)
          VALUES ($1, $2, clock_timestamp() + ($3 * INTERVAL '1 second'))
        `,
        [instanceId, socketId, CHAT_CONNECTION_LEASE_SECONDS],
      );
    } else {
      await client.query(
        `
          UPDATE chat_connections
          SET expires_at = clock_timestamp() + ($3 * INTERVAL '1 second')
          WHERE instance_id = $1 AND socket_id = $2
        `,
        [instanceId, socketId, CHAT_CONNECTION_LEASE_SECONDS],
      );
    }

    const connected =
      existing.rows.length === 0 ? currentCount + 1 : currentCount;
    await notifyChatEvent(client, {type: "presence", origin: instanceId});
    return connected;
  });

export const releaseChatConnection = async (
  instanceId: string,
  socketId: string,
): Promise<number> =>
  withCapacityLock(async (client) => {
    await client.query(
      "DELETE FROM chat_connections WHERE instance_id = $1 AND socket_id = $2",
      [instanceId, socketId],
    );
    const result = await client.query<{count: string}>(
      `
        SELECT count(*)::text AS count
        FROM chat_connections
        WHERE expires_at > clock_timestamp()
      `,
    );
    const connected = Number(result.rows[0].count);
    await notifyChatEvent(client, {type: "presence", origin: instanceId});
    return connected;
  });

export const renewChatConnections = async (
  instanceId: string,
  socketIds: string[],
): Promise<Set<string>> => {
  if (socketIds.length === 0) {
    return new Set();
  }

  const result = await pool.query<{socket_id: string}>(
    `
      UPDATE chat_connections
      SET expires_at = clock_timestamp() + ($3 * INTERVAL '1 second')
      WHERE instance_id = $1
        AND socket_id = ANY($2::text[])
        AND expires_at > clock_timestamp()
      RETURNING socket_id
    `,
    [instanceId, socketIds, CHAT_CONNECTION_LEASE_SECONDS],
  );
  return new Set(result.rows.map((row) => row.socket_id));
};

export const countActiveChatConnections = async (): Promise<number> => {
  const result = await pool.query<{count: string}>(
    `
      SELECT count(*)::text AS count
      FROM chat_connections
      WHERE expires_at > clock_timestamp()
    `,
  );
  return Number(result.rows[0].count);
};

export const notifyChatPresence = async (instanceId: string): Promise<void> => {
  await pool.query("SELECT pg_notify($1, $2)", [
    CHAT_EVENT_CHANNEL,
    JSON.stringify({type: "presence", origin: instanceId}),
  ]);
};

export const insertChatMessageForConnection = async (
  instanceId: string,
  socketId: string,
  username: string,
  message: string,
): Promise<ChatMessage | null> =>
  withCapacityLock(async (client) => {
    const connection = await client.query(
      `
        SELECT 1
        FROM chat_connections
        WHERE instance_id = $1
          AND socket_id = $2
          AND expires_at > clock_timestamp()
      `,
      [instanceId, socketId],
    );
    if (connection.rows.length === 0) {
      return null;
    }

    const result = await client.query<ChatMessageRow>(
      `
        INSERT INTO chat_messages (username, message)
        VALUES ($1, $2)
        RETURNING id, username, message, created_at
      `,
      [username, message],
    );
    if (result.rows.length === 0) {
      throw new Error("Chat message INSERT returned no rows");
    }

    const item = toChatMessage(result.rows[0]);
    await notifyChatEvent(client, {
      type: "message",
      origin: instanceId,
      messageId: item.id,
    });
    return item;
  });

export const findChatMessageById = async (
  id: string,
): Promise<ChatMessage | null> => {
  const result = await pool.query<ChatMessageRow>(
    `
      SELECT id, username, message, created_at
      FROM chat_messages
      WHERE id = $1
    `,
    [id],
  );
  return result.rows[0] ? toChatMessage(result.rows[0]) : null;
};
