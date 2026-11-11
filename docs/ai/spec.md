# AI質問機能 詳細設計書 (`docs/ai/spec.md`)

## 1. システム全体構成と役割分担

```text
+------------------+         +--------------------+         +-----------------------+         +---------------------+
|  ブラウザ (Client) | <-----> | Express (Backend)  | <-----> | Gemini API            |         | PostgreSQL (Neon)   |
| (public/ai/)     |  Fetch  | (Router/Ctrl/Svc)  |   SDK   | (External AI API)     |   Pool  | (ai_qa_logs)        |
+------------------+         +--------------------+         +-----------------------+         +---------------------+
```

- **ブラウザ (Client / `public/ai/`)**
  - 入力フォームの描画および送信前バリデーション（前後空白除去後1〜2,000文字）。
  - 待機中（ローディング）のボタン非活性化制御およびブラウザタイムアウト（45秒）監視。
  - `fetch` による非同期通信と、応答結果（成功・0件・原因別エラー）のDOM描画（`textContent` によるXSS対策）。
- **Express (Backend / `src/apps/ai/`)**
  - リクエスト受信、デモ制御ミドルウェア（`NODE_ENV=production` 時の `503 DEMO_DISABLED` ブロック）、JSON本文上限（16KiB）の適用。
  - バリデーション実行、タイムアウト制御（30秒）、Gemini API との通信仲介（過去文脈なしの単発送信）。
  - AI応答取得とDB保存のトランザクション/整合性制御（両方成功時のみ `201 Created` を返却）。
- **Gemini API (External AI Service)**
  - 送信された質問テキストに基づく回答文の生成。
- **データベース (PostgreSQL / Neon / `ai_qa_logs`)**
  - `ai_qa_logs` テーブルへの質問・回答データの永続化。
  - 最新20件の履歴データ抽出 (`created_at DESC, id DESC`)。

---

## 2. ファイル構成とレイヤーの責務 (DES-AI-001 〜 009)

授業の構成目安に基づき、以下のファイル構成で実装・追加を行う。

```text
├── index.ts                            # Express アプリ共通設定・ルーティング・グローバルエラー処理
├── db.ts                               # 共通 DB 接続 Pool (PostgreSQL / Neon)
├── local.ts                            # ローカル開発起動用エントリーポイント
├── sql/
│   └── ai/
│       └── 030_create_ai_qa_logs.sql   # DB作成・インデックス作成用 SQL スクリプト
├── src/
│   └── apps/
│       └── ai/
│           ├── aiRouter.ts             # [Router] /api/ai 配下のルーティング受付 (/ask, /history)
│           ├── aiController.ts         # [Controller] 入力検証・生成・保存・応答のフロー制御
│           ├── aiService.ts            # [Service] Gemini API との通信・タイムアウト制御
│           ├── aiModel.ts              # [Model] SQL による履歴保存・取得
│           ├── aiError.ts              # [Error] AI 機能用公開例外クラスの定義
│           └── aiMiddleware.ts         # [Middleware] デモ制御・問い合わせ ID 付与等
├── public/
│   └── ai/
│       ├── index.html                  # 質問画面 (HTML)
│       └── app.js                      # 画面側の Fetch 通信・DOM 描画
└── docs/
    └── ai/                             # ドキュメント管理ディレクトリ
```

### レイヤー別の詳細責務
- **`aiRouter.ts` (DES-AI-001)**: `POST /api/ai/ask` および `GET /api/ai/history` のエンドポイントマッピングとミドルウェア適用。
- **`aiController.ts` (DES-AI-002)**: リクエストボディ検証 ➔ `aiService` 呼出 ➔ `aiModel` 保存 ➔ 応答レスポンス（`201` / `200` / 各種エラー）の実行順序制御。
- **`aiService.ts` (DES-AI-003)**: Gemini API SDK との通信、30秒タイムアウト（`AbortController`）制御、SDK リトライ無効化設定。
- **`aiModel.ts` (DES-AI-004)**: `pool.query()` による `ai_qa_logs` テーブルへの `INSERT` および `SELECT` クエリの実行。
- **`aiError.ts` (DES-AI-005)**: HTTP ステータスコードやエラーコード（`DEMO_DISABLED` 等）を保持するカスタム例外クラス。
- **`aiMiddleware.ts` (DES-AI-006)**: Production 環境でのアクセス遮断（`503 DEMO_DISABLED`）およびリクエスト追跡用の問い合わせ ID（Request ID）付与。
- **`index.html` (DES-AI-007)**: 入力フォーム、送信ボタン、エラー表示エリア、回答表示エリア、履歴一覧エリアの構造化。
- **`app.js` (DES-AI-008)**: イベントハンドリング、45秒タイムアウト監視、`fetch` 送受信、エスケープ表示。
- **`030_create_ai_qa_logs.sql` (DES-AI-009)**: `ai_qa_logs` テーブルおよび複合降順インデックスの DDL。

---

## 3. 画面設計・状態遷移 (UI State)

画面 (`public/ai/index.html` + `public/ai/app.js`) は以下の 5 つの状態を持ち、フロントエンドスクリプトにより DOM 状態を遷移させる。

```text
                 +-----------------------+
                 | 1. 初期表示 (Initial) |
                 +-----------------------+
                             | (送信ボタン押下)
                             v
                 +-----------------------+
                 | 2. 待機中 (Loading)   |
                 +-----------------------+
                    /        |        \
(API成功 & DB成功) /         |         \ (エラー発生 / タイムアウト)
                  v          |          v
   +------------------+      |    +-------------------+
   | 3. 成功 (Success)|      |    | 5. 失敗 (Error)   |
   +------------------+      |    +-------------------+
                             | (履歴取得時 0件)
                             v
                   +-------------------+
                   | 4. 履歴0件 (Empty)|
                   +-------------------+
```

### 各状態の表示・挙動仕様
1. **初期表示 (Initial)**:
   - フォーム空値。`GET /ai` アクセス時に `index.html` を読み込み、初期化処理として `GET /api/ai/history` を発行。
2. **待機中 (Loading)**:
   - 送信ボタンを `disabled` 化し、テキストを「送信中...」に変更。スピナー等を表示。
3. **成功 (Success)**:
   - HTTP `201` レスポンス受信後、AI の回答テキストを回答表示エリアへ描画。フォームをクリアし、履歴一覧の最上部に新規データを挿入。
4. **履歴0件 (Empty)**:
   - `GET /api/ai/history` のレスポンスが空配列 `[]` の場合、履歴エリアに「まだ質問履歴がありません」を表示。
5. **失敗 (Error)**:
   - エラーレスポンス受信時（400/500/502/503/504）、対応するエラーメッセージを画面エラー枠へ赤字表示。送信ボタンの `disabled` を解除。

---

## 4. API詳細仕様 (REST API Spec)

### 4.1. 質問送信 API
- **URL**: `POST /api/ai/ask`
- **Content-Type**: `application/json` (本文サイズ上限 16KiB)
- **リクエストボディ**:
  ```json
  {
    "question": "Express でのルーティング設計のコツを教えてください"
  }
  ```
- **保存成功レスポンス (`201 Created`)**:
  ```json
  {
    "status": "success",
    "data": {
      "id": 25,
      "question": "Express でのルーティング設計のコツを教えてください",
      "answer": "Express のルーティング設計では、Router モジュールを利用して...",
      "createdAt": "2026-11-11T06:00:00.000Z"
    }
  }
  ```

### 4.2. 履歴取得 API
- **URL**: `GET /api/ai/history`
- **正常時レスポンス (`200 OK`)**:
  ```json
  {
    "status": "success",
    "data": [
      {
        "id": 25,
        "question": "Express でのルーティング設計のコツを教えてください",
        "answer": "Express のルーティング設計では...",
        "createdAt": "2026-11-11T06:00:00.000Z"
      }
    ]
  }
  ```
  *※ 履歴データが0件の場合も HTTP 200 となり、`"data": []` を返却する。*

### 4.3. エラーレスポンス定義一覧

| HTTP Status | エラーコード | 発生要因・条件 | レスポンスボディ例 |
| :--- | :--- | :--- | :--- |
| **400 Bad Request** | `INVALID_INPUT` | 前後空白除去後 0文字 または 2,001文字以上 / 不正JSON | `{"status":"error","code":"INVALID_INPUT","message":"1文字以上2,000文字以内で入力してください"}` |
| **500 Internal Error** | `SAVE_FAILED` | DB保存処理の失敗 / 内部障害 | `{"status":"error","code":"SAVE_FAILED","message":"データの保存に失敗しました"}` |
| **502 Bad Gateway** | `AI_SERVICE_ERROR` | Gemini API 通信エラー | `{"status":"error","code":"AI_SERVICE_ERROR","message":"AIサービスと通信できませんでした。時間をおいて再度お試しください"}` |
| **503 Service Unavailable** | `DEMO_DISABLED` | Production環境等での公開停止制御 | `{"status":"error","code":"DEMO_DISABLED","message":"デモ機能は停止中です"}` |
| **504 Gateway Timeout** | `AI_TIMEOUT` | Gemini API 通信が30秒超過 | `{"status":"error","code":"AI_TIMEOUT","message":"AIサービスからの応答がタイムアウトしました"}` |

---

## 5. データベース設計 (`sql/ai/030_create_ai_qa_logs.sql`)

### 5.1. DDL スクリプト定義
`sql/ai/030_create_ai_qa_logs.sql` として以下の内容を配置する。

```sql
-- テーブル作成
CREATE TABLE IF NOT EXISTS ai_qa_logs (
    id BIGSERIAL PRIMARY KEY,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- 最新20件取得の高速化用複合インデックス
CREATE INDEX IF NOT EXISTS idx_ai_qa_logs_created_at_id ON ai_qa_logs (created_at DESC, id DESC);
```

### 5.2. 実行 SQL クエリ仕様 (`aiModel.ts`)

- **データ保存 (INSERT)**:
  ```sql
  INSERT INTO ai_qa_logs (question, answer)
  VALUES ($1, $2)
  RETURNING id, question, answer, created_at;
  ```

- **履歴取得 (SELECT)**:
  ```sql
  SELECT id, question, answer, created_at
  FROM ai_qa_logs
  ORDER BY created_at DESC, id DESC
  LIMIT 20;
  ```

---

## 6. ミドルウェア・ルーティング登録順序 (`index.ts` 統合設計)

既存の `index.ts` の動作を破壊しないよう、以下の正確な順序でミドルウェア・ルーティング・エラーハンドラーを登録する。

1. **JSON 本文受信制限ミドルウェア**
   - `app.use(express.json({ limit: "16kb" }));`
   - *※ 16KiB を超えるリクエストボディを受信した場合、Express 標準または次のエラーハンドラーによりステータス 400 Bad Request（または 413 Payload Too Large）の JSON レスポンスを返却する。*
2. **不正 JSON パースエラーハンドラー (既存)**
   - `SyntaxError` かつ `status 400` の場合に BAD_REQUEST JSON を返す処理。
3. **フォームパース・静的ファイル設定 (既存)**
   - `app.use(express.urlencoded({ extended: true }));`
   - `app.use(express.static(path.join(process.cwd(), "public")));` (`/ai` アクセス時に `public/ai/index.html` が公開される)
4. **AIデモ制御ミドルウェア (`aiMiddleware.ts`) 【新規追加】**
   - `NODE_ENV === 'production'` 時に `/api/ai/ask` および `/api/ai/history` へのリクエストを検知し、即座に `503 DEMO_DISABLED` を返却。
5. **既存ルーティング (既存)**
   - `GET /`, `/api/db-check`, `/db-sample`, `/todo`, `/todo-v2`, `/api/v1/todos`, `/api/v2/todos`
6. **AI API ルーティング (`aiRouter.ts`) 【新規追加】**
   - `app.use('/api/ai', aiRouter);`
7. **404 ハンドラー 【新規追加/改善】**
   - 未定義エンドポイントへのアクセスに対し `404 Not Found` レスポンスを返却。
8. **グローバル例外ハンドラー 【新規追加/改善】**
   - キャッチされなかった例外（`aiError` 等）を捕捉し、サーバー降下を防ぎつつ適切なレスポンスを返却。

---

## 7. セキュリティ設計

- **秘密情報管理**:
  - Gemini API キーはコード中に直書きせず、`process.env.GEMINI_API_KEY`（または `AI_API_KEY`）から読み込む。`.env` ファイルはリポジトリ管理対象外とする。
- **XSS (Cross-Site Scripting) 対策**:
  - `app.js` による動的 DOM 描画時、`innerHTML` は用いず、必ず `element.textContent` を使用してエスケープ出力を行う。
- **SQL インジェクション対策**:
  - `aiModel.ts` 内での DB クエリ実行時は、必ず `pg` ライブラリのパラメータ化クエリ (`$1`, `$2`) を使用する。
- **限定ログ出力**:
  - サーバーログ (`console.error` 等) に API キーやユーザーの個人情報・入力本文を出力せず、リクエスト ID・エラーコード・スタックトレーサビリティ情報のみを出力する。

---

## 8. 非同期・タイムアウト・リトライ・アトミック性設計

- **タイムアウト制御**:
  - バックエンド (`aiService.ts`): `AbortController` を使用して Gemini API 通信に 30 秒のタイムアウトを設定。30秒経過時は処理を中絶して `504 AI_TIMEOUT` を発生させる。
  - フロントエンド (`app.js`): `fetch` 通信に 45 秒のタイムアウトを設定。
- **SDK 自動再試行の無効化**:
  - Gemini API SDK 初期化時に、自動リトライ回数を 0 に明示設定する（例: `maxRetries: 0`）。
- **部分成功の扱い（アトミック性保証）**:
  - 「Gemini API からの回答正常取得」と「DB への保存完了」の両方が成立した段階で初めてクライアントに `201 Created` を返す。
  - Gemini API から回答を得られても DB 保存で例外が発生した場合は、回答データを破棄し、クライアントには `500 SAVE_FAILED` を返却する。

---

## 9. 環境別運用 (Preview と Production)

- **Preview / Local デモ環境 (`NODE_ENV !== 'production'`)**:
  - 画面表示 (`GET /ai`)、質問送信 (`POST /api/ai/ask`)、履歴取得 (`GET /api/ai/history`) の全機能が正常動作。
- **Production 本番環境 (`NODE_ENV === 'production'`)**:
  - 画面表示 (`GET /ai`) はアクセス可能。
  - API (`POST /api/ai/ask`, `GET /api/ai/history`) は `aiMiddleware` により `503 Service Unavailable` (`DEMO_DISABLED`) を返し、外部 API の無制限な呼び出しや課金を防ぐ。

---

## 10. REQ-AI-* と DES-AI-* および確認方法の対応表

| 要件ID | 設計ID | 概要・対象 | 実証・テスト確認方法 |
| :--- | :--- | :--- | :--- |
| **REQ-AI-F001** | DES-AI-001<br>DES-AI-002<br>DES-AI-007<br>DES-AI-008 | 画面アクセス・質問API・バリデーション | ・`GET /ai` アクセスで `index.html` が描画されるか<br>・0文字/2,001文字送信時に画面にエラーが出るか<br>・16KiB超のJSON送信時に 400 が返るか (curl) |
| **REQ-AI-F002** | DES-AI-007<br>DES-AI-008 | AI応答表示・ボタン非活性 | ・送信直後にボタンが `disabled` になるか<br>・応答受領後に回答が表示されボタンが有効化されるか |
| **REQ-AI-F003** | DES-AI-003 | 単発質問送信・リトライなし | ・Gemini API への送信プロンプトに過去履歴が含まれないか<br>・通信エラー時に即時エラー復帰するか |
| **REQ-AI-F004** | DES-AI-002<br>DES-AI-005<br>DES-AI-008 | 原因別エラー表示 | ・400/500/502/503/504 各発生時に対応メッセージが画面表示されるか |
| **REQ-AI-F005** | DES-AI-004<br>DES-AI-007 | 履歴表示・0件表示 | ・DBデータが0件の時に「まだ質問履歴がありません」と出るか<br>・データ存在時に一覧表示されるか |
| **REQ-AI-N001** | DES-AI-003<br>DES-AI-008 | 応答タイムアウト制御 | ・Gemini API 応答を遅延させ、30秒で 504 が返るか<br>・45秒でフロント待機が解除されるか |
| **REQ-AI-N002** | DES-AI-003 | 機密情報管理 | ・ソースコード内に API キーが存在しないか<br>・環境変数から正しくキーを読み込めるか |
| **REQ-AI-N003** | DES-AI-001 | 既存機能への影響ゼロ | ・`/todo`, `/todo-v2`, `/api/v1/todos` 等が問題なく動作するか |
| **REQ-AI-N004** | DES-AI-006 | Production公開停止制御 | ・`NODE_ENV=production` で API 呼び出し時に `503 DEMO_DISABLED` が返るか |
| **REQ-AI-D001** | DES-AI-004<br>DES-AI-009 | DBアトミック保存・最新20件 | ・DB保存失敗時に 500 となり AI 回答が隠蔽されるか<br>・保存成功時に 201 が返り、最新20件が降順取得できるか |