ALTER TABLE rooms ADD COLUMN alias TEXT;
CREATE UNIQUE INDEX rooms_alias ON rooms (alias) WHERE alias IS NOT NULL;

CREATE TABLE settings (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE creation_days (
  day INTEGER PRIMARY KEY,
  salt TEXT NOT NULL,
  rooms INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE creation_addresses (
  day INTEGER NOT NULL,
  address TEXT NOT NULL,
  rooms INTEGER NOT NULL,
  PRIMARY KEY (day, address)
) STRICT, WITHOUT ROWID;

CREATE TABLE creation_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hash TEXT NOT NULL UNIQUE,
  note TEXT NOT NULL,
  uses_left INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE operations (
  id TEXT PRIMARY KEY,
  command TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  started_at INTEGER,
  result TEXT
) STRICT, WITHOUT ROWID;
CREATE INDEX operations_waiting ON operations (requested_at) WHERE started_at IS NULL;
