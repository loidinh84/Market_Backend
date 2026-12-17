-- Android / Mobile Push Notifications: bảng lưu FCM device token theo người chơi
-- Idempotent (an toàn khi chạy lặp lại trên Neon PostgreSQL)
-- Có thể chạy bằng:
--   npx prisma db execute --file prisma/migrations_manual/20261216_player_device_tokens.sql --schema prisma/schema.prisma

CREATE TABLE IF NOT EXISTS player_device_tokens (
  id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id           UUID        NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  token               TEXT        NOT NULL UNIQUE,
  platform            VARCHAR(16) NOT NULL DEFAULT 'android',
  push_enabled        BOOLEAN     NOT NULL DEFAULT TRUE,
  last_friend_push_at TIMESTAMPTZ NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS player_device_tokens_player_enabled_idx
  ON player_device_tokens (player_id, push_enabled);
