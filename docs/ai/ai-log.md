# AI質問アプリ V2 実装記録

## 実装内容

- `/ai/v2/` に会話一覧、新規会話作成、会話別履歴、質問入力画面を追加。
- `/api/ai/v2/conversations` で会話を作成・一覧取得。
- `/api/ai/v2/conversations/:conversationId/turns` で会話履歴を取得し、質問を送信。
- 会話名は前後空白を除いて1〜50コードポイント、質問は1〜2,000コードポイントで検証。
- 画面表示は各会話の最新20往復。Geminiには同一会話の最新5往復を古い順に送り、今回の質問を続ける。
- AI回答の取得とDB保存が両方成功した場合だけ `201 Created` を返す。
- AI V1の履歴テーブルと分離した `ai_conversations`、`ai_conversation_turns` を使用。
- 既存の `/api/ai` Production停止ミドルウェアにより、V2 APIもProductionでは `503` となる。

## DBスキーマと利用方法

[031_create_ai_v2_conversations.sql](../../sql/ai/031_create_ai_v2_conversations.sql) は、確認を得て現在の `.env` の `DATABASE_URL` に適用済み。別のPostgreSQL/Neon環境へ配置する場合は、その環境にも同じSQLを適用する。既存の `GEMINI_API_KEY`、`GEMINI_MODEL` を使用し、追加の秘密情報は不要。

ローカル起動後、`http://localhost:3000/ai/v2/` を開く。V1画面からもV2へ移動できる。ログイン機能はなく、同じDBを使う利用者間で会話一覧を共有する。

## 確認

- `npm run build` 成功。
- V1/V2画面JavaScriptの構文チェック成功。
- モックによるAPI確認: 会話名・質問のコードポイント境界、最新20往復・文脈5往復の順序、DB保存失敗時に成功応答しないこと。
- モックによる画面確認: 会話作成、質問送信、回答・履歴表示、再読み込み後の再開。
- ローカルHTTP確認: `/ai/v2/` と会話一覧APIが200。DBから空の会話一覧を取得。
- 実Gemini通信とブラウザーでの実操作は未確認。