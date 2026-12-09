import {Request, Response, NextFunction} from "express";
import {AiError} from "../aiError";
import {generateConversationAnswer} from "../aiService";
import {
  createConversation,
  findConversation,
  findRecentConversationTurns,
  insertConversationTurn,
  listConversations,
} from "./aiV2Model";

const MAX_TITLE_LENGTH = 50;
const MAX_PROMPT_LENGTH = 2000;
const DISPLAY_TURN_LIMIT = 20;
const CONTEXT_TURN_LIMIT = 5;
const MAX_BIGINT_ID = 9223372036854775807n;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const validateText = (
  value: unknown,
  minLength: number,
  maxLength: number,
  message: string,
): string => {
  if (typeof value !== "string") {
    throw new AiError(message, 400, "INVALID_INPUT");
  }

  const normalized = value.trim();
  const length = Array.from(normalized).length;
  if (length < minLength || length > maxLength) {
    throw new AiError(message, 400, "INVALID_INPUT");
  }
  return normalized;
};

const validateConversationId = (value: string | string[] | undefined): string => {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    throw new AiError("会話IDが不正です", 400, "INVALID_CONVERSATION_ID");
  }

  if (BigInt(value) > MAX_BIGINT_ID) {
    throw new AiError("会話IDが不正です", 400, "INVALID_CONVERSATION_ID");
  }
  return value;
};

const forwardFailure = (
  error: unknown,
  operation: string,
  message: string,
  code: string,
  next: NextFunction,
): void => {
  if (error instanceof AiError) {
    next(error);
    return;
  }

  console.error(operation, {
    name: error instanceof Error ? error.name : "UnknownError",
  });
  next(new AiError(message, 500, code));
};

export const getConversations = async (
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    res.status(200).json({
      success: true,
      items: await listConversations(),
    });
  } catch (error) {
    forwardFailure(
      error,
      "AI V2会話一覧の取得に失敗しました",
      "会話一覧の取得に失敗しました",
      "CONVERSATIONS_FETCH_FAILED",
      next,
    );
  }
};

export const postConversation = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!isRecord(req.body)) {
      throw new AiError("会話名を入力してください", 400, "INVALID_INPUT");
    }

    const title = validateText(
      req.body.title,
      1,
      MAX_TITLE_LENGTH,
      "会話名は1〜50文字で入力してください",
    );
    const item = await createConversation(title);
    res.status(201).json({success: true, item});
  } catch (error) {
    forwardFailure(
      error,
      "AI V2会話の作成に失敗しました",
      "会話の作成に失敗しました",
      "CONVERSATION_CREATE_FAILED",
      next,
    );
  }
};

export const getConversationTurns = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const conversationId = validateConversationId(req.params.conversationId);
    const conversation = await findConversation(conversationId);
    if (!conversation) {
      throw new AiError("指定された会話が見つかりません", 404, "NOT_FOUND");
    }

    const items = await findRecentConversationTurns(
      conversationId,
      DISPLAY_TURN_LIMIT,
    );
    res.status(200).json({success: true, items});
  } catch (error) {
    forwardFailure(
      error,
      "AI V2会話履歴の取得に失敗しました",
      "会話履歴の取得に失敗しました",
      "CONVERSATION_TURNS_FETCH_FAILED",
      next,
    );
  }
};

export const postConversationTurn = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const conversationId = validateConversationId(req.params.conversationId);
    if (!isRecord(req.body)) {
      throw new AiError("質問を入力してください", 400, "INVALID_INPUT");
    }
    const prompt = validateText(
      req.body.prompt,
      1,
      MAX_PROMPT_LENGTH,
      "質問は1〜2,000文字で入力してください",
    );

    const conversation = await findConversation(conversationId);
    if (!conversation) {
      throw new AiError("指定された会話が見つかりません", 404, "NOT_FOUND");
    }

    const previousTurns = await findRecentConversationTurns(
      conversationId,
      CONTEXT_TURN_LIMIT,
    );
    const response = await generateConversationAnswer(previousTurns, prompt);
    const item = await insertConversationTurn(
      conversationId,
      prompt,
      response,
    );

    res.status(201).json({success: true, item});
  } catch (error) {
    forwardFailure(
      error,
      "AI V2質問の処理に失敗しました",
      "質問の処理に失敗しました",
      "CONVERSATION_TURN_FAILED",
      next,
    );
  }
};
