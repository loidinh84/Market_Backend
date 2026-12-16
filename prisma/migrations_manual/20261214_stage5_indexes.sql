-- Stage 5 Production Indexes (idempotent, an toàn khi chạy lặp lại trên Neon PostgreSQL)
-- Có thể chạy bằng: npx prisma db execute --file prisma/migrations_manual/20261214_stage5_indexes.sql --schema prisma/schema.prisma

CREATE INDEX IF NOT EXISTS market_listings_status_created_idx
  ON market_listings (status, created_at DESC);

CREATE INDEX IF NOT EXISTS refresh_tokens_user_idx
  ON refresh_tokens (user_id);

CREATE INDEX IF NOT EXISTS refresh_tokens_expires_idx
  ON refresh_tokens (expires_at);

CREATE INDEX IF NOT EXISTS users_status_idx
  ON users (status);

CREATE INDEX IF NOT EXISTS chat_conversations_kind_idx
  ON chat_conversations (kind);

CREATE INDEX IF NOT EXISTS matches_open_idx
  ON matches (ended_at, started_at);

CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_uidx
  ON users (LOWER(username))
  WHERE username IS NOT NULL;
