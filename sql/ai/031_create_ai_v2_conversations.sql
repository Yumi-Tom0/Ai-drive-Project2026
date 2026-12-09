CREATE TABLE IF NOT EXISTS ai_conversations (
    id BIGSERIAL PRIMARY KEY,
    title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 50),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ai_conversations_created_at_id
ON ai_conversations (created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS ai_conversation_turns (
    id BIGSERIAL PRIMARY KEY,
    conversation_id BIGINT NOT NULL
        REFERENCES ai_conversations (id) ON DELETE CASCADE,
    prompt TEXT NOT NULL CHECK (char_length(btrim(prompt)) BETWEEN 1 AND 2000),
    response_text TEXT NOT NULL CHECK (char_length(btrim(response_text)) > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ai_conversation_turns_conversation_id_id
ON ai_conversation_turns (conversation_id, id DESC);
