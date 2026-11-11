import {Request, Response, NextFunction} from "express";

/**
 * Production環境などデモ無効時に /api/ai 配下のアクセスを遮断するミドルウェア
 */
export const aiDemoGuard = (
  req: Request,
  res: Response,
  next: NextFunction,
): void => {
  if (process.env.NODE_ENV === "production") {
    res.status(503).json({
      status: "error",
      code: "DEMO_DISABLED",
      message: "デモ機能は停止中です",
    });
    return;
  }
  next();
};

/**
 * リクエスト追跡用IDを付与するミドルウェア
 */
export const aiRequestId = (
  req: Request,
  res: Response,
  next: NextFunction,
): void => {
  const requestId =
    req.headers["x-request-id"] ||
    `req_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  res.setHeader("X-Request-ID", requestId);
  next();
};
