-- Esquema del historial ANTERIOR a la unidad 3a (commit 3468293, SCHEMA de apps/gateway-baileys/src/history/store.ts).
-- Generado en la unidad 3a2 volcando sqlite_master tras ejecutar ese SCHEMA. No editar a mano.

CREATE TABLE history_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('message', 'media', 'backfill_chat')),
  natural_key TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  fase TEXT
);

CREATE INDEX history_queue_due ON history_queue (status, next_attempt_at);

CREATE TABLE history_chats (
  jid TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('individual', 'group')),
  display_name TEXT,
  display_name_marca INTEGER,
  oldest_key TEXT,
  oldest_ts INTEGER,
  newest_ts INTEGER,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'importing', 'complete', 'partial')),
  messages_imported INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE history_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE history_names (
  jid TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('address_book', 'push_name')),
  rango INTEGER,
  marca INTEGER,
  updated_at INTEGER NOT NULL
);
