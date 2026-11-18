import {GoogleGenAI} from "@google/genai";
import {AiError} from "./aiError";

const EXTERNAL_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_TOKENS = 1024;
const INITIAL_ATTEMPTS_ONLY = 1;

/**
 * 質問テキストだけを受け取り、Gemini API から単発回答を生成して返す
 * - 過去履歴は送信しない
 * - 外部待機 30 秒 / 出力上限 1024 トークン
 * - SDK の再試行を初回 1 回に制限 (retryOptions: { attempts: 1 })
 * - 空回答は失敗として扱い、生例外を返さず安全な固定コードへ変換する
 */
export const generateAnswer = async (prompt: string): Promise<string> => {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const model = process.env.GEMINI_MODEL?.trim();

  if (!apiKey || !model) {
    console.error("AI設定エラー: 環境変数が未設定です", {
      hasApiKey: Boolean(apiKey),
      hasModel: Boolean(model),
    });
    throw new AiError(
      "AIサービスの設定が完了していません",
      500,
      "AI_CONFIG_ERROR",
    );
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: EXTERNAL_TIMEOUT_MS,
      retryOptions: {
        attempts: INITIAL_ATTEMPTS_ONLY,
      },
    },
  });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, EXTERNAL_TIMEOUT_MS);

  try {
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        abortSignal: controller.signal,
      },
    });

    const answerText =
      typeof response.text === "string" ? response.text.trim() : "";

    if (!answerText) {
      throw new AiError(
        "AIから有効な回答を取得できませんでした",
        502,
        "AI_EMPTY_RESPONSE",
      );
    }

    return answerText;
  } catch (error: unknown) {
    if (error instanceof AiError) {
      throw error;
    }

    const isAbortOrTimeout =
      controller.signal.aborted ||
      (error instanceof Error &&
        (error.name === "AbortError" ||
          error.name === "TimeoutError" ||
          /timeout|timed out|aborted/i.test(error.message)));

    if (isAbortOrTimeout) {
      console.error("Gemini API 通信がタイムアウトしました", {
        timeoutMs: EXTERNAL_TIMEOUT_MS,
      });
      throw new AiError(
        "AIサービスからの応答がタイムアウトしました",
        504,
        "AI_TIMEOUT",
      );
    }

    console.error("Gemini API 通信に失敗しました", {
      name: error instanceof Error ? error.name : "UnknownError",
    });

    throw new AiError(
      "AIサービスと通信できませんでした。時間をおいて再度お試しください",
      502,
      "AI_SERVICE_ERROR",
    );
  } finally {
    clearTimeout(timeoutId);
  }
};
