CREATE TABLE IF NOT EXISTS chat_messages (
    id BIGSERIAL PRIMARY KEY,
    username TEXT NOT NULL
        CHECK (char_length(btrim(username)) BETWEEN 1 AND 30),
    message TEXT NOT NULL
        CHECK (char_length(btrim(message)) BETWEEN 1 AND 1000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_created_at_id
ON chat_messages (created_at DESC, id DESC);
