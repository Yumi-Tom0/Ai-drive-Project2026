-- AI質問応答履歴テーブル作成（既存テーブル・データは削除・再作成しない）
CREATE TABLE IF NOT EXISTS ai_qa_logs (
    id BIGSERIAL PRIMARY KEY,
    prompt TEXT NOT NULL CHECK (char_length(trim(prompt)) > 0),
    response_text TEXT NOT NULL CHECK (char_length(response_text) > 0),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 最新20件取得（created_at DESC, id DESC）の高速化用インデックス
CREATE INDEX IF NOT EXISTS idx_ai_qa_logs_created_at_id
ON ai_qa_logs (created_at DESC, id DESC);