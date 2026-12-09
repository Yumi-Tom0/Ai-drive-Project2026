import {Router, Request, Response, NextFunction} from "express";
import {getAiHistory, postAiAsk} from "./aiController";
import {AiError} from "./aiError";
import {aiV2Router} from "./v2/aiV2Router";

export const aiRouter = Router();

// 会話機能 V2
aiRouter.use("/v2", aiV2Router);

// 質問送信 API
aiRouter.post("/ask", postAiAsk);

// 履歴取得 API
aiRouter.get("/history", getAiHistory);

// AI機能用エラーハンドラー（サーバークラッシュおよびHTMLエラー返却の防止）
aiRouter.use(
  (err: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    if (err instanceof AiError) {
      res.status(err.statusCode).json({
        success: false,
        status: "error",
        code: err.code,
        message: err.message,
      });
      return;
    }

    console.error("AI APIで予期せぬエラーが発生しました", {
      name: err instanceof Error ? err.name : "UnknownError",
    });

    res.status(500).json({
      success: false,
      status: "error",
      code: "AI_INTERNAL_ERROR",
      message: "サーバー内部エラーが発生しました",
    });
  },
);
