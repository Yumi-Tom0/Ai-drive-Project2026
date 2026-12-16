import {randomBytes} from "crypto";
import {pool} from "../../../db";
import type {PoolClient} from "pg";

export const MAX_CHAT_V2_ROOMS = 5;
export const MAX_CHAT_V2_SEATS = 5;
export const CHAT_V2_SEAT_LEASE_SECONDS = 60;
export const CHAT_V2_EVENT_CHANNEL = "chat_v2_cluster_events";

const CHAT_V2_CAPACITY_LOCK_NAMESPACE = 1128354133;
const CHAT_V2_CAPACITY_LOCK_ID = 1;

type RoomRow = {
  id: string | number;
  name: string;
  password_hash: string;
  expires_at: Date | string;
  created_at: Date | string;
};

type SeatRow = {
  room_id: string | number;
  seat_token: string;
  instance_id: string;
  socket_id: string;
};

type MessageRow = {
  id: string | number;
  room_id: string | number;
  username: string;
  message: string;
  created_at: Date | string;
};

export type ChatV2Room = {
  id: string;
  name: string;
  expiresAt: string;
  createdAt: string;
  connected: number;
};

export type ChatV2Message = {
  id: string;
  roomId: string;
  username: string;
  message: string;
  createdAt: string;
};

const toIsoString = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();

const toRoom = (row: RoomRow, connected: number): ChatV2Room => ({
  id: String(row.id),
  name: row.name,
  expiresAt: toIsoString(row.expires_at),
  createdAt: toIsoString(row.created_at),
  connected,
});

const toMessage = (row: MessageRow): ChatV2Message => ({
  id: String(row.id),
  roomId: String(row.room_id),
  username: row.username,
  message: row.message,
  createdAt: toIsoString(row.created_at),
});

const withCapacityLock = async <T>(
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query("BEGIN");
    transactionStarted = true;
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [
      CHAT_V2_CAPACITY_LOCK_NAMESPACE,
      CHAT_V2_CAPACITY_LOCK_ID,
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
        console.error("チャットV2のDBトランザクションを戻せませんでした", {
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

const notifyChatV2Event = async (
  client: PoolClient,
  event: Record<string, string>,
): Promise<void> => {
  await client.query("SELECT pg_notify($1, $2)", [
    CHAT_V2_EVENT_CHANNEL,
    JSON.stringify(event),
  ]);
};

const purgeExpiredRooms = async (client: PoolClient): Promise<boolean> => {
  const result = await client.query(
    "DELETE FROM chat_v2_rooms WHERE expires_at <= clock_timestamp()",
  );
  return (result.rowCount ?? 0) > 0;
};

export const listChatV2Rooms = async (): Promise<ChatV2Room[]> => {
  await withCapacityLock(async (client) => {
    const removed = await purgeExpiredRooms(client);
    if (removed) {
      await notifyChatV2Event(client, {type: "rooms-updated", origin: "db"});
    }
  });

  const result = await pool.query<RoomRow & {connected: string}>(
    `
      SELECT r.id, r.name, r.expires_at, r.created_at,
             count(s.seat_token)::text AS connected
      FROM chat_v2_rooms r
      LEFT JOIN chat_v2_seats s
        ON s.room_id = r.id
       AND s.lease_expires_at > clock_timestamp()
      WHERE r.expires_at > clock_timestamp()
      GROUP BY r.id
      ORDER BY r.created_at DESC, r.id DESC
    `,
  );
  return result.rows.map((row) => toRoom(row, Number(row.connected)));
};

export const createChatV2Room = async (
  name: string,
  passwordHash: string,
  durationMinutes: number,
  origin: string,
): Promise<ChatV2Room | null> =>
  withCapacityLock(async (client) => {
    await purgeExpiredRooms(client);
    const countResult = await client.query<{count: string}>(
      "SELECT count(*)::text AS count FROM chat_v2_rooms",
    );
    if (Number(countResult.rows[0].count) >= MAX_CHAT_V2_ROOMS) {
      return null;
    }

    const result = await client.query<RoomRow>(
      `
        INSERT INTO chat_v2_rooms (name, password_hash, expires_at)
        VALUES (
          $1,
          $2,
          clock_timestamp() + ($3 * INTERVAL '1 minute')
        )
        RETURNING id, name, password_hash, expires_at, created_at
      `,
      [name, passwordHash, durationMinutes],
    );
    const room = toRoom(result.rows[0], 0);
    await notifyChatV2Event(client, {
      type: "rooms-updated",
      origin,
    });
    return room;
  });

export const findChatV2Room = async (
  roomId: string,
): Promise<(ChatV2Room & {passwordHash: string}) | null> => {
  const result = await pool.query<RoomRow>(
    `
      SELECT id, name, password_hash, expires_at, created_at
      FROM chat_v2_rooms
      WHERE id = $1 AND expires_at > clock_timestamp()
    `,
    [roomId],
  );
  if (!result.rows[0]) {
    return null;
  }
  const room = toRoom(result.rows[0], 0);
  return {...room, passwordHash: result.rows[0].password_hash};
};

export const claimChatV2Seat = async (
  roomId: string,
  requestedToken: string | null,
  instanceId: string,
  socketId: string,
  origin: string,
): Promise<
  | {status: "joined"; seatToken: string; connected: number}
  | {status: "full" | "expired" | "invalid-seat"}
> =>
  withCapacityLock(async (client) => {
    const roomResult = await client.query(
      `
        SELECT 1 FROM chat_v2_rooms
        WHERE id = $1 AND expires_at > clock_timestamp()
      `,
      [roomId],
    );
    if (roomResult.rows.length === 0) {
      return {status: "expired"};
    }

    await client.query(
      "DELETE FROM chat_v2_seats WHERE room_id = $1 AND lease_expires_at <= clock_timestamp()",
      [roomId],
    );

    if (requestedToken) {
      const existing = await client.query(
        `
          SELECT 1 FROM chat_v2_seats
          WHERE room_id = $1
            AND seat_token = $2
            AND lease_expires_at > clock_timestamp()
        `,
        [roomId, requestedToken],
      );
      if (existing.rows.length > 0) {
        await client.query(
          `
            UPDATE chat_v2_seats
            SET instance_id = $3,
                socket_id = $4,
                lease_expires_at = LEAST(
                  clock_timestamp() + ($5 * INTERVAL '1 second'),
                  (SELECT expires_at FROM chat_v2_rooms WHERE id = $1)
                )
            WHERE room_id = $1 AND seat_token = $2
          `,
          [
            roomId,
            requestedToken,
            instanceId,
            socketId,
            CHAT_V2_SEAT_LEASE_SECONDS,
          ],
        );
        const connected = await countChatV2Seats(client, roomId);
        await notifyChatV2Event(client, {
          type: "room-presence",
          origin,
          roomId,
        });
        return {status: "joined", seatToken: requestedToken, connected};
      }
      return {status: "invalid-seat"};
    }

    const count = await countChatV2Seats(client, roomId);
    if (count >= MAX_CHAT_V2_SEATS) {
      return {status: "full"};
    }

    const seatToken = randomBytes(32).toString("base64url");
    const insertResult = await client.query(
      `
        INSERT INTO chat_v2_seats (
          room_id, seat_token, instance_id, socket_id, lease_expires_at
        )
        SELECT $1, $2, $3, $4,
               LEAST(
                 clock_timestamp() + ($5 * INTERVAL '1 second'),
                 expires_at
               )
        FROM chat_v2_rooms
        WHERE id = $1 AND expires_at > clock_timestamp()
      `,
      [
        roomId,
        seatToken,
        instanceId,
        socketId,
        CHAT_V2_SEAT_LEASE_SECONDS,
      ],
    );
    if (insertResult.rowCount !== 1) {
      return {status: "expired"};
    }
    const connected = count + 1;
    await notifyChatV2Event(client, {
      type: "room-presence",
      origin,
      roomId,
    });
    return {status: "joined", seatToken, connected};
  });

const countChatV2Seats = async (
  client: PoolClient,
  roomId: string,
): Promise<number> => {
  const result = await client.query<{count: string}>(
    `
      SELECT count(*)::text AS count
      FROM chat_v2_seats
      WHERE room_id = $1 AND lease_expires_at > clock_timestamp()
    `,
    [roomId],
  );
  return Number(result.rows[0].count);
};

export const getChatV2RoomPresence = async (
  roomId: string,
): Promise<number> => {
  const result = await pool.query<{count: string}>(
    `
      SELECT count(*)::text AS count
      FROM chat_v2_seats s
      JOIN chat_v2_rooms r ON r.id = s.room_id
      WHERE s.room_id = $1
        AND s.lease_expires_at > clock_timestamp()
        AND r.expires_at > clock_timestamp()
    `,
    [roomId],
  );
  return Number(result.rows[0].count);
};

export const leaveChatV2Seat = async (
  roomId: string,
  seatToken: string,
  instanceId: string,
  socketId: string,
  origin: string,
): Promise<number> =>
  withCapacityLock(async (client) => {
    await client.query(
      `
        DELETE FROM chat_v2_seats
        WHERE room_id = $1
          AND seat_token = $2
          AND instance_id = $3
          AND socket_id = $4
      `,
      [roomId, seatToken, instanceId, socketId],
    );
    const connected = await countChatV2Seats(client, roomId);
    await notifyChatV2Event(client, {
      type: "room-presence",
      origin,
      roomId,
    });
    return connected;
  });

export const renewChatV2Seats = async (
  instanceId: string,
  seats: Array<{roomId: string; socketId: string; seatToken: string}>,
): Promise<Set<string>> => {
  if (seats.length === 0) {
    return new Set();
  }
  const result = await pool.query<{room_id: string; socket_id: string}>(
    `
      UPDATE chat_v2_seats s
      SET lease_expires_at = LEAST(
        clock_timestamp() + ($1 * INTERVAL '1 second'),
        r.expires_at
      )
      FROM chat_v2_rooms r,
           unnest($2::bigint[], $3::text[], $4::text[]) AS active(room_id, socket_id, seat_token)
      WHERE s.room_id = active.room_id
        AND s.socket_id = active.socket_id
        AND s.seat_token = active.seat_token
        AND s.instance_id = $5
        AND s.lease_expires_at > clock_timestamp()
        AND r.id = s.room_id
        AND r.expires_at > clock_timestamp()
      RETURNING s.room_id::text, s.socket_id
    `,
    [
      CHAT_V2_SEAT_LEASE_SECONDS,
      seats.map((seat) => seat.roomId),
      seats.map((seat) => seat.socketId),
      seats.map((seat) => seat.seatToken),
      instanceId,
    ],
  );
  return new Set(result.rows.map((row) => `${row.room_id}:${row.socket_id}`));
};

export const insertChatV2Message = async (
  roomId: string,
  seatToken: string,
  instanceId: string,
  socketId: string,
  username: string,
  message: string,
  origin: string,
): Promise<ChatV2Message | null> =>
  withCapacityLock(async (client) => {
    const seat = await client.query(
      `
        SELECT 1
        FROM chat_v2_seats s
        JOIN chat_v2_rooms r ON r.id = s.room_id
        WHERE s.room_id = $1
          AND s.seat_token = $2
          AND s.instance_id = $3
          AND s.socket_id = $4
          AND s.lease_expires_at > clock_timestamp()
          AND r.expires_at > clock_timestamp()
      `,
      [roomId, seatToken, instanceId, socketId],
    );
    if (seat.rows.length === 0) {
      return null;
    }

    const result = await client.query<MessageRow>(
      `
        INSERT INTO chat_v2_messages (room_id, username, message)
        VALUES ($1, $2, $3)
        RETURNING id, room_id, username, message, created_at
      `,
      [roomId, username, message],
    );
    const item = toMessage(result.rows[0]);
    await notifyChatV2Event(client, {
      type: "room-message",
      origin,
      roomId,
      messageId: item.id,
    });
    return item;
  });

export const findRecentChatV2Messages = async (
  roomId: string,
): Promise<ChatV2Message[]> => {
  const result = await pool.query<MessageRow>(
    `
      SELECT id, room_id, username, message, created_at
      FROM (
        SELECT id, room_id, username, message, created_at
        FROM chat_v2_messages
        WHERE room_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT 20
      ) recent_messages
      ORDER BY created_at ASC, id ASC
    `,
    [roomId],
  );
  return result.rows.map(toMessage);
};

export const findChatV2Message = async (
  roomId: string,
  messageId: string,
): Promise<ChatV2Message | null> => {
  const result = await pool.query<MessageRow>(
    `
      SELECT id, room_id, username, message, created_at
      FROM chat_v2_messages
      WHERE room_id = $1 AND id = $2
    `,
    [roomId, messageId],
  );
  return result.rows[0] ? toMessage(result.rows[0]) : null;
};

export const cleanExpiredChatV2Data = async (
  origin: string,
): Promise<void> => {
  await withCapacityLock(async (client) => {
    const removedRooms = await purgeExpiredRooms(client);
    const expiredSeats = await client.query<{room_id: string}>(
      `
        DELETE FROM chat_v2_seats
        WHERE lease_expires_at <= clock_timestamp()
        RETURNING room_id::text
      `,
    );
    const affectedRoomIds = new Set(
      expiredSeats.rows.map((row) => row.room_id),
    );
    for (const roomId of affectedRoomIds) {
      await notifyChatV2Event(client, {
        type: "room-presence",
        origin,
        roomId,
      });
    }
    if (removedRooms) {
      await notifyChatV2Event(client, {type: "rooms-updated", origin});
    }
  });
};
