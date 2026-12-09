import {pool} from "../../../../db";

type ConversationRow = {
  id: string;
  title: string;
  created_at: Date | string;
};

type ConversationTurnRow = {
  id: string;
  conversation_id: string;
  prompt: string;
  response_text: string;
  created_at: Date | string;
};

export type AiConversation = {
  id: string;
  title: string;
  createdAt: string;
};

export type AiConversationTurn = {
  id: string;
  conversationId: string;
  prompt: string;
  response: string;
  createdAt: string;
};

const toIsoString = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();

const toConversation = (row: ConversationRow): AiConversation => ({
  id: String(row.id),
  title: row.title,
  createdAt: toIsoString(row.created_at),
});

const toConversationTurn = (
  row: ConversationTurnRow,
): AiConversationTurn => ({
  id: String(row.id),
  conversationId: String(row.conversation_id),
  prompt: row.prompt,
  response: row.response_text,
  createdAt: toIsoString(row.created_at),
});

export const listConversations = async (): Promise<AiConversation[]> => {
  const result = await pool.query<ConversationRow>(`
    SELECT id, title, created_at
    FROM ai_conversations
    ORDER BY created_at DESC, id DESC
  `);
  return result.rows.map(toConversation);
};

export const createConversation = async (
  title: string,
): Promise<AiConversation> => {
  const result = await pool.query<ConversationRow>(
    `
      INSERT INTO ai_conversations (title)
      VALUES ($1)
      RETURNING id, title, created_at
    `,
    [title],
  );
  if (result.rows.length === 0) {
    throw new Error("Conversation INSERT returned no rows");
  }
  return toConversation(result.rows[0]);
};

export const findConversation = async (
  id: string,
): Promise<AiConversation | null> => {
  const result = await pool.query<ConversationRow>(
    `
      SELECT id, title, created_at
      FROM ai_conversations
      WHERE id = $1
    `,
    [id],
  );
  return result.rows[0] ? toConversation(result.rows[0]) : null;
};

export const findRecentConversationTurns = async (
  conversationId: string,
  limit: number,
): Promise<AiConversationTurn[]> => {
  const result = await pool.query<ConversationTurnRow>(
    `
      SELECT id, conversation_id, prompt, response_text, created_at
      FROM (
        SELECT id, conversation_id, prompt, response_text, created_at
        FROM ai_conversation_turns
        WHERE conversation_id = $1
        ORDER BY id DESC
        LIMIT $2
      ) recent_turns
      ORDER BY id ASC
    `,
    [conversationId, limit],
  );
  return result.rows.map(toConversationTurn);
};

export const insertConversationTurn = async (
  conversationId: string,
  prompt: string,
  response: string,
): Promise<AiConversationTurn> => {
  const result = await pool.query<ConversationTurnRow>(
    `
      INSERT INTO ai_conversation_turns (conversation_id, prompt, response_text)
      VALUES ($1, $2, $3)
      RETURNING id, conversation_id, prompt, response_text, created_at
    `,
    [conversationId, prompt, response],
  );
  if (result.rows.length === 0) {
    throw new Error("Conversation turn INSERT returned no rows");
  }
  return toConversationTurn(result.rows[0]);
};
