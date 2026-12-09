# AI質問機能 段階的実装計画 (`docs/ai/tasks.md`)

## 1. 概要・スコープ定義

### 1.1 標準課題スコープ（授業時間内の実装対象）
- 共通準備・ビルド設定
- DBテーブルおよびインデックスの作成
- 履歴取得 API (`GET /api/ai/history`) の実装
- 模擬回答による質問送信 API (`POST /api/ai/ask`) とアトミック保存の実装
- Gemini API との実機通信・タイムアウト・リトライ制御の実装
- 履歴表示 UI (`public/ai/index.html`, `app.js`) の実装
- 質問送信 UI とローディング・二重送信防止制御の実装
- 原因別エラーハンドリングと画面表示の実装
- デモ制御（Preview/Production切り替え）と既存機能の動作確認

### 1.2 発展課題スコープ（標準実装対象外）
- 過去の会話履歴をAPIに送るマルチターン対話（コンテキスト送信）
- ブラウザ/SDKにおける自動再試行（リトライ）制御
- ユーザーログイン認証およびユーザー単位の個別履歴分離
- Production（本番公開）環境でのAPI実機能解放

---

## 2. 段階的実装タスク一覧

### ステップ 1: 共通準備
* **作業ID**: TASK-AI-01
* **対応REQ・DES**: REQ-AI-N002, REQ-AI-N003 / DES-AI-001, DES-AI-005, DES-AI-006
* **変更対象ファイル**: `tsconfig.json`, `index.ts`, `.env.example`, `src/apps/ai/aiError.ts`, `src/apps/ai/aiMiddleware.ts`
* **作業内容**: 
  * `tsconfig.json` の `"include"` に `"src/**/*.ts"` 等を追加し、`src/apps/ai/` 配下がトランスパイル対象に含まれるよう修正する。
  * カスタム例外クラス (`aiError.ts`) およびデモ制御ミドルウェアのスケルトン (`aiMiddleware.ts`) を新規作成する。
  * `.env.example` に必要環境変数名 `GEMINI_API_KEY` を記載する。
  * `index.ts` にミドルウェア登録用の基本構造を準備する。
* **確認方法**: `npm run build` または `npm run dev` を実行し、既存機能に影響がないか確認する。
* **期待結果**: コンパイルエラーが発生せず、既存ルート（`/todo`, `/api/v1/todos` 等）が正常動作すること。

---

### ステップ 2: データベース (DB) 準備
* **作業ID**: TASK-AI-02
* **対応REQ・DES**: REQ-AI-D001 / DES-AI-004, DES-AI-009
* **変更対象ファイル**: `sql/ai/030_create_ai_qa_logs.sql`, `src/apps/ai/aiModel.ts`
* **作業内容**:
  * DDL スクリプト `sql/ai/030_create_ai_qa_logs.sql` を作成し、`ai_qa_logs` テーブルおよび複合降順インデックス `idx_ai_qa_logs_created_at_id` を定義する。
  * Neon (PostgreSQL) データベースに対して SQL を実行しテーブルを作成する。
  * `aiModel.ts` に `saveQaLog()` (データ挿入) および `getQaHistory()` (最新20件取得) のクエリ実行メソッドを実装する。
* **確認方法**: DB クライアントツール等でテーブル構造を確認し、`aiModel.ts` の単体クエリ確認を行う。
* **期待結果**: テーブルおよびインデックスが正常に作成され、SQL エラーなくデータ挿入と最新20件の降順取得が行えること。

---

### ステップ 3: 履歴取得 API の実装
* **作業ID**: TASK-AI-03
* **対応REQ・DES**: REQ-AI-F005, REQ-AI-D001 / DES-AI-001, DES-AI-002, DES-AI-004
* **変更対象ファイル**: `src/apps/ai/aiRouter.ts`, `src/apps/ai/aiController.ts`, `index.ts`
* **作業内容**:
  * `aiRouter.ts` に `GET /api/ai/history` ルートを定義する。
  * `aiController.ts` で `aiModel.getQaHistory()` を呼び出し、取得結果を `200 OK` でレスポンス（0件時は空配列 `[]`）として返却する処理を記述する。
  * `index.ts` に `app.use('/api/ai', aiRouter)` を追加登録する。
* **確認方法**: `curl` またはブラウザで `GET http://localhost:3000/api/ai/history` へリクエストを送信する。
* **期待結果**: ステータス `200 OK` が返り、`{"status":"success","data":[]}`（データ存在時はオブジェクト配列）が正しく返却されること。

---

### ステップ 4: 模擬回答の保存とアトミック性検証
* **作業ID**: TASK-AI-04
* **対応REQ・DES**: REQ-AI-F001, REQ-AI-D001 / DES-AI-001, DES-AI-002, DES-AI-003(モック), DES-AI-004
* **変更対象ファイル**: `src/apps/ai/aiController.ts`, `src/apps/ai/aiService.ts` (モック実装)
* **作業内容**:
  * `aiController.ts` に `POST /api/ai/ask` の基本フロー（リクエスト検証 ➔ モック回答生成 ➔ DB保存 ➔ `201 Created` 応答）を実装する。
  * JSON受信サイズ上限（16KiB）および入力文字数（前後空白除去後1〜2,000文字）のバリデーションを組み込む。
  * DB保存に失敗した場合はAI回答をクライアントへ返さず、`500 SAVE_FAILED` を返すアトミック制御を確認する。
* **確認方法**: `curl` 等で `POST http://localhost:3000/api/ai/ask` に正常テキスト、空文字、2,001文字以上のテキストを送信する。
* **期待結果**:
  * 正常値送信時: 模擬回答が DB に保存され `201 Created` が返却されること。
  * 入力不正時: DB に保存されず `400 Bad Request` が返却されること。

---

### ステップ 5: 実 AI (Gemini API) 通信の実装
* **作業ID**: TASK-AI-05
* **対応REQ・DES**: REQ-AI-F003, REQ-AI-N001, REQ-AI-N002 / DES-AI-003
* **変更対象ファイル**: `src/apps/ai/aiService.ts`, `package.json`
* **作業内容**:
  * Gemini API SDK パッケージをプロジェクトに導入する。
  * `aiService.ts` にて環境変数 `GEMINI_API_KEY` を用いて SDK を初期化し、自動リトライ回数を 0 に設定する。
  * `AbortController` による 30 秒タイムアウト制御を組み込み、過去文脈を含めない単発質問プロンプトを送信する実通信処理を実装する。
* **確認方法**: `.env` に有効な API キーを設定し、`POST /api/ai/ask` を実行する。無効なキー設定時やタイムアウト時の動作も確認する。
* **期待結果**: Gemini API が生成した実際の回答文が DB に保存され `201 Created` で返却されること。APIエラー時は `502 Bad Gateway`、30秒超過時は `504 Gateway Timeout` が返却されること。

---

### ステップ 6: 履歴表示 UI の実装
* **作業ID**: TASK-AI-06
* **対応REQ・DES**: REQ-AI-F005 / DES-AI-007, DES-AI-008
* **変更対象ファイル**: `public/ai/index.html`, `public/ai/app.js`
* **作業内容**:
  * `index.html` に履歴一覧表示用の HTML 要素構造を構築する。
  * `app.js` の画面初期化処理にて `GET /api/ai/history` を Fetch 呼び出しする。
  * レスポンスが 0 件の場合は「まだ質問履歴がありません」と表示し、データが存在する場合は `element.textContent` を用いて降順一覧を描画する。
* **確認方法**: ブラウザで `http://localhost:3000/ai` にアクセスし、データ0件時およびデータ挿入後の表示を確認する。
* **期待結果**: ページ読み込み時に0件案内文、または最新20件の履歴データが XSS 安全に描画されること。

---

### ステップ 7: 質問送信 UI と状態制御の実装
* **作業ID**: TASK-AI-07
* **対応REQ・DES**: REQ-AI-F001, REQ-AI-F002 / DES-AI-007, DES-AI-008
* **変更対象ファイル**: `public/ai/index.html`, `public/ai/app.js`
* **作業内容**:
  * `index.html` に質問入力フォーム、送信ボタン、ローディング枠、回答表示領域を作成する。
  * `app.js` にフォーム送信ハンドラを実装し、送信前バリデーション、送信ボタンの `disabled` 化、ローディング表示への切り替えを行う。
  * フロントエンド側待機タイマー（45秒）を設定する。
  * レスポンス `201` 受領時、回答表示領域へ結果を描画し、フォームを初期化して履歴一覧の先頭に新要素を追記する。
* **確認方法**: ブラウザから質問を入力して送信ボタンを押し、ボタン非活性化・ローディング表示・回答描画・履歴更新を確認する。
* **期待結果**: 通信中の連打・二重送信が防止され、応答受領後に回答が表示されて履歴が即座に更新されること。

---

### ステップ 8: 異常系ハンドリングと画面エラー表示の実装
* **作業ID**: TASK-AI-08
* **対応REQ・DES**: REQ-AI-F004, REQ-AI-N001 / DES-AI-002, DES-AI-005, DES-AI-008
* **変更対象ファイル**: `src/apps/ai/aiController.ts`, `public/ai/app.js`
* **作業内容**:
  * API レスポンスのエラーコード・ステータス（400/500/502/503/504）に応じたユーザー向けメッセージを、画面のエラー表示エリアに赤字で描画する処理を実装する。
  * 45秒のフロントタイムアウト発生時、または 504 受信時にローディングを解除し、「応答がタイムアウトしました」と画面表示する。
* **確認方法**: 空文字送信(400)、APIキー無効化(502)、DB停止(500)、通信遅延(504/45秒タイムアウト)を擬似発生させる。
* **期待結果**: サーバープロセスが降下せず、各エラーに対応した分かりやすいメッセージが画面に表示され、送信ボタンが再活性化されること。

---

### ステップ 9: Preview / デモ制御および全体動作確認
* **作業ID**: TASK-AI-09
* **対応REQ・DES**: REQ-AI-N003, REQ-AI-N004 / DES-AI-001, DES-AI-006
* **変更対象ファイル**: `src/apps/ai/aiMiddleware.ts`, `index.ts`
* **作業内容**:
  * `NODE_ENV=production` 設定時、`POST /api/ai/ask` および `GET /api/ai/history` へのアクセスを検知して即座に `503 Service Unavailable` (`DEMO_DISABLED`) を返すデモ制御ミドルウェアを有効化する。
  * 既存の TODO 機能（`/todo`, `/api/v1/todos` 等）の回帰テストを実施する。
* **確認方法**: 
  * `NODE_ENV=production` 環境でサーバーを起動し、`/api/ai` 配下へアクセスする。
  * 既存の TODO 画面および API へアクセスして動作を確認する。
* **期待結果**: Production 設定時に API が `503 DEMO_DISABLED` で確実に保護され、かつ既存機能が一切問題なく動作すること。