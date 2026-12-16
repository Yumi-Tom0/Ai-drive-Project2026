CREATE TABLE IF NOT EXISTS chat_connections (
    instance_id TEXT NOT NULL,
    socket_id TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (instance_id, socket_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_connections_expires_at
ON chat_connections (expires_at);
