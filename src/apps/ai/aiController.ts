import {Request, Response, NextFunction} from "express";
import {findRecentQaLogs, insertQaLog} from "./aiModel";
import {generateAnswer} from "./aiService";
import {AiError} from "./aiError";

const MIN_PROMPT_LENGTH = 1;
const MAX_PROMPT_LENGTH = 2000;

/**
 * 入力質問テキストの検証・正規化（AI呼び出し前に必ず実行）
 * - 文字列型であること
 * - 前後空白除去後 1〜2,000 Unicodeコードポイント以内であること
 */
const validateAndNormalizePrompt = (body: unknown): string => {
  if (typeof body !== "object" || body === null) {
    throw new AiError(
      "1文字以上2,000文字以内で入力してください",
      400,
      "INVALID_INPUT",
    );
  }

  const record = body as Record<string, unknown>;
  const rawInput =
    typeof record.prompt === "string"
      ? record.prompt
      : typeof record.question === "string"
        ? record.question
        : null;

  if (rawInput === null) {
    throw new AiError(
      "1文字以上2,000文字以内で入力してください",
      400,
      "INVALID_INPUT",
    );
  }

  const trimmed = rawInput.trim();
  const codePointLength = Array.from(trimmed).length;

  if (
    codePointLength < MIN_PROMPT_LENGTH ||
    codePointLength > MAX_PROMPT_LENGTH
  ) {
    throw new AiError(
      "1文字以上2,000文字以内で入力してください",
      400,
      "INVALID_INPUT",
    );
  }

  return trimmed;
};

/**
 * GET /api/ai/history
 * 最新の質問応答履歴を最大20件取得して返却する（0件でも 200 / success: true / items: []）
 */
export const getAiHistory = async (
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const items = await findRecentQaLogs();
    res.status(200).json({
      success: true,
      items,
    });
  } catch (error) {
    console.error("AI履歴の取得に失敗しました", {
      name: error instanceof Error ? error.name : "UnknownError",
    });
    next(new AiError("履歴の取得に失敗しました", 500, "HISTORY_FETCH_FAILED"));
  }
};

/**
 * POST /api/ai/ask
 * 実行順序: 1. 入力検証 -> 2. 回答生成 -> 3. DB保存 -> 4. 201応答
 */
export const postAiAsk = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    // 1. 入力検証（AI呼出前に必ず検証）
    const normalizedPrompt = validateAndNormalizePrompt(req.body);

    // 2. AI回答生成（TASK-03では模擬回答を返却）
    const responseText = await generateAnswer(normalizedPrompt);

    // 3. DB保存（失敗時は回答データを返却せず 500 SAVE_FAILED とする）
    let savedItem;
    try {
      savedItem = await insertQaLog(normalizedPrompt, responseText);
      // } catch (dbError) {
      //   console.error("AI応答のDB保存に失敗しました", {
      //     name: dbError instanceof Error ? dbError.name : "UnknownError",
      //   });
      //   throw new AiError("データの保存に失敗しました", 500, "SAVE_FAILED");
      // }
    } catch (dbError: any) {
      console.error("AI応答のDB保存に失敗しました", {
        name: dbError instanceof Error ? dbError.name : "UnknownError",
        pgCode: dbError?.code, // 例: "42P01" (テーブルなし), "42703" (カラムなし)
        detail: dbError?.message, // PostgreSQLのエラー概要
      });
      throw new AiError("データの保存に失敗しました", 500, "SAVE_FAILED");
    }

    // 4. 保存成功で 201 Created を返却
    res.status(201).json({
      success: true,
      status: "success",
      item: savedItem,
      data: savedItem,
    });
  } catch (error) {
    next(error);
  }
};
