import express, {Request, Response, NextFunction} from "express";
import {createServer} from "http";
import path from "path";
import {Server} from "socket.io";
import {pool} from "./db"; // db.tsで作成したNeonへの接続を利用する
import {todoRouter} from "./src/apps/todo/todoRouter";
import {todoRouterV2} from "./src/apps/todo/v2/todoRouterV2";
import { aiDemoGuard, aiRequestId } from "./src/apps/ai/aiMiddleware";
import {aiRouter} from "./src/apps/ai/aiRouter";
import {registerChatSocket} from "./src/apps/chat/chatSocket";
import {registerChatV2Socket} from "./src/apps/chat/chatV2Socket";

const app = express(); // Expressアプリケーションを作成
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORTは1〜65535の整数で指定してください");
}
type Product = {id: number; name: string; price: number};

// ------------------------------
// AI機能用共通ミドルウェア（16KiB制限・デモ停止制御）
// ------------------------------
app.use("/api/ai", aiRequestId);
app.use("/api/ai", aiDemoGuard);
app.use("/api/ai", express.json({ limit: "16kb" }));
app.use("/api/ai", (err: any, _req: Request, res: Response, next: NextFunction) => {
  if (err && err.type === "entity.too.large") {
    res.status(400).json({
      success: false,
      status: "error",
      code: "PAYLOAD_TOO_LARGE",
      message: "リクエストサイズが上限（16KiB）を超えています",
    });
    return;
  }
  if (
    err instanceof SyntaxError &&
    "status" in err &&
    err.status === 400 &&
    "body" in err
  ) {
    res.status(400).json({
      success: false,
      status: "error",
      code: "BAD_REQUEST",
      message: "不正なJSONフォーマットです",
    });
    return;
  }
  next(err);
});

// ------------------------------
// Expressの基本設定
// ------------------------------
// JSONボディパーサーの追加（APIのリクエストボディを受け取るため）
app.use(express.json());

// 不正なJSONを受け取った場合のエラーハンドラー（標準HTMLエラーの防止）
app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
  if (
    err instanceof SyntaxError &&
    "status" in err &&
    err.status === 400 &&
    "body" in err
  ) {
    res.status(400).json({
      status: "error",
      code: "BAD_REQUEST",
      message: "不正なJSONフォーマットです",
      details: [],
    });
    return;
  }
  next(err);
});

app.use(express.urlencoded({extended: true})); // フォームから送信されたデータを受け取れるようにする
app.get("/chat", (_req: Request, res: Response): void => {
  res.sendFile(path.join(process.cwd(), "public", "chat", "index.html"));
});
app.get(["/chat-v2", "/chat-v2/"], (_req: Request, res: Response): void => {
  res.sendFile(path.join(process.cwd(), "public", "chat", "v2", "index.html"));
});
app.use(express.static(path.join(process.cwd(), "public"))); // CSSや画像などの静的ファイルを公開する
app.set("view engine", "ejs"); // テンプレートエンジンにEJSを設定
app.set("views", path.join(process.cwd(), "views")); // EJSファイルを保存するフォルダーを指定

// ------------------------------
// AI機能用ルーティング
// ------------------------------
app.use("/api/ai", aiRouter);

// ------------------------------
// ルーティング
// ------------------------------

// 「/」にアクセスされたときの処理
app.get("/", (req: Request, res: Response): void => {
  res.render("index");
});

// Neonへの接続をSELECT文で確認する
app.get("/api/db-check", async (_req, res) => {
  try {
    const result = await pool.query("SELECT 1 AS connection_test");
    res.json({
      status: "ok",
      database: result.rows[0].connection_test === 1 ? "connected" : "error",
    });
  } catch (error) {
    console.error("DB接続確認に失敗しました", error);
    res.status(503).json({status: "error", database: "unavailable"});
  }
});

app.get("/db-sample", async (_req, res) => {
  try {
    const result = await pool.query<Product>(
      "SELECT id, name, price FROM products ORDER BY id",
    );
    res.render("db-sample", {products: result.rows});
  } catch (error) {
    console.error("商品一覧の取得に失敗しました", error);
    res.status(503).send("商品一覧を表示できません");
  }
});

// ------------------------------
// TODO 画面および API のルーティング登録
// ------------------------------
// V1 TODO画面
app.get("/todo", (_req: Request, res: Response): void => {
  res.render("todo/index");
});

// V2 TODO画面
app.get("/todo-v2", (_req: Request, res: Response): void => {
  res.render("todo/index_v2");
});

// V1 API
app.use('/api/v1/todos', todoRouter);

// V2 API
app.use('/api/v2/todos', todoRouterV2);

// ------------------------------
// サーバー起動
// ------------------------------

const httpServer = createServer(app);
const io = new Server(httpServer);
registerChatSocket(io);
registerChatV2Socket(io);

httpServer.listen(port, (): void => {
  console.log(`Server started: http://localhost:${port}`);
});