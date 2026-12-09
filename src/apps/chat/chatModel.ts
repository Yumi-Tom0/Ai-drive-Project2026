import {pool} from "../../../db";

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

export const insertChatMessage = async (
  username: string,
  message: string,
): Promise<ChatMessage> => {
  const result = await pool.query<ChatMessageRow>(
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
  return toChatMessage(result.rows[0]);
};
