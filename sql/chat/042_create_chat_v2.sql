CREATE TABLE IF NOT EXISTS chat_v2_rooms (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 50),
    password_hash TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_chat_v2_rooms_expires_at_id
ON chat_v2_rooms (expires_at, id);

CREATE TABLE IF NOT EXISTS chat_v2_seats (
    room_id BIGINT NOT NULL
        REFERENCES chat_v2_rooms (id) ON DELETE CASCADE,
    seat_token TEXT NOT NULL,
    instance_id TEXT NOT NULL,
    socket_id TEXT NOT NULL,
    lease_expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (room_id, seat_token),
    UNIQUE (instance_id, socket_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_v2_seats_room_lease
ON chat_v2_seats (room_id, lease_expires_at);

CREATE TABLE IF NOT EXISTS chat_v2_messages (
    id BIGSERIAL PRIMARY KEY,
    room_id BIGINT NOT NULL
        REFERENCES chat_v2_rooms (id) ON DELETE CASCADE,
    username TEXT NOT NULL
        CHECK (char_length(btrim(username)) BETWEEN 1 AND 30),
    message TEXT NOT NULL
        CHECK (char_length(btrim(message)) BETWEEN 1 AND 1000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_chat_v2_messages_room_created_id
ON chat_v2_messages (room_id, created_at DESC, id DESC);
