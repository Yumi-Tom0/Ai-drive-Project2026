import {pool} from "../../../db";

/**
 * DBテーブル (ai_qa_logs) の行データ型
 */
type AiQaLogRow = {
  id: string | number;
  prompt: string;
  response_text: string;
  created_at: Date | string;
};

/**
 * API公開用の履歴アイテム型
 */
export type AiQaLogItem = {
  id: number;
  prompt: string;
  response: string;
  createdAt: string;
};

/**
 * DB行を公開用フォーマット (id, prompt, response, createdAt) へ変換する
 */
const toPublicQaLogItem = (row: AiQaLogRow): AiQaLogItem => {
  const numericId = typeof row.id === "number" ? row.id : Number(row.id);
  const createdAtIso =
    row.created_at instanceof Date
      ? row.created_at.toISOString()
      : new Date(row.created_at).toISOString();

  return {
    id: Number.isNaN(numericId) ? 0 : numericId,
    prompt: row.prompt,
    response: row.response_text,
    createdAt: createdAtIso,
  };
};

/**
 * 固定のSELECT文で最新の質問応答履歴を最大20件取得する
 */
export const findRecentQaLogs = async (): Promise<AiQaLogItem[]> => {
  const sql = `
    SELECT id, prompt, response_text, created_at
    FROM ai_qa_logs
    ORDER BY created_at DESC, id DESC
    LIMIT 20;
  `;
  const result = await pool.query<AiQaLogRow>(sql);
  return result.rows.map(toPublicQaLogItem);
};

/**
 * 質問と回答を ai_qa_logs テーブルへ保存し、公開用フォーマットで返却する
 */
export const insertQaLog = async (
  prompt: string,
  responseText: string
): Promise<AiQaLogItem> => {
  const sql = `
    INSERT INTO ai_qa_logs (prompt, response_text)
    VALUES ($1, $2)
    RETURNING id, prompt, response_text, created_at;
  `;
  const result = await pool.query<AiQaLogRow>(sql, [prompt, responseText]);
  if (result.rows.length === 0) {
    throw new Error("INSERT returned no rows");
  }
  return toPublicQaLogItem(result.rows[0]);
};