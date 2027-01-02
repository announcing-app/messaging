export type Migration = (sql: SqlStorage) => void

const initial: Migration = (sql) => {
  sql.exec(`
    CREATE TABLE room (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      alias TEXT,
      created_at INTEGER NOT NULL,
      closed_at INTEGER,
      challenge_key BLOB NOT NULL,
      setup_token_hash TEXT,
      setup_user_id TEXT,
      setup_expires_at INTEGER,
      passphrase TEXT,
      joining_paused INTEGER NOT NULL DEFAULT 0 CHECK (joining_paused IN (0, 1)),
      rev INTEGER NOT NULL DEFAULT 0,
      used INTEGER NOT NULL DEFAULT 0,
      capacity INTEGER NOT NULL DEFAULT 50000000,
      capacity_fixed INTEGER NOT NULL DEFAULT 0 CHECK (capacity_fixed IN (0, 1)),
      push_public_key TEXT,
      push_private_key BLOB
    ) STRICT
  `)
  sql.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      position INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK (status IN ('invited', 'active', 'suspended')),
      admin INTEGER NOT NULL CHECK (admin IN (0, 1)),
      name TEXT NOT NULL,
      display_name TEXT,
      icon TEXT,
      icon_version INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      joined_at INTEGER,
      wrote_at INTEGER,
      read_seq INTEGER NOT NULL DEFAULT 0
    ) STRICT, WITHOUT ROWID
  `)
  sql.exec(`
    CREATE TABLE passkeys (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users (id),
      public_key BLOB NOT NULL,
      counter INTEGER NOT NULL,
      transports TEXT NOT NULL,
      aaguid TEXT NOT NULL,
      backed_up INTEGER NOT NULL CHECK (backed_up IN (0, 1)),
      wrapped_key TEXT NOT NULL,
      key_version INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER NOT NULL
    ) STRICT, WITHOUT ROWID
  `)
  sql.exec('CREATE INDEX passkeys_user ON passkeys (user_id)')
  sql.exec(`
    CREATE TABLE passes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES users (id),
      device TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER NOT NULL
    ) STRICT
  `)
  sql.exec('CREATE INDEX passes_user ON passes (user_id, last_used_at)')
  sql.exec(`
    CREATE TABLE used_challenges (
      nonce TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    ) STRICT, WITHOUT ROWID
  `)
  sql.exec(`
    CREATE TABLE invites (
      user_id TEXT PRIMARY KEY REFERENCES users (id),
      id TEXT NOT NULL UNIQUE,
      issued_by TEXT NOT NULL REFERENCES users (id),
      verifier_hash TEXT NOT NULL,
      wrapped_key TEXT NOT NULL,
      key_version INTEGER NOT NULL,
      failures INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT, WITHOUT ROWID
  `)
  sql.exec(`
    CREATE TABLE messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL,
      sender TEXT REFERENCES users (id),
      target TEXT REFERENCES users (id),
      body TEXT NOT NULL,
      reactions TEXT,
      sent_at INTEGER NOT NULL,
      rev INTEGER NOT NULL,
      deleted_at INTEGER,
      deleted_by TEXT CHECK (deleted_by IN ('sender', 'admin'))
    ) STRICT
  `)
  sql.exec('CREATE INDEX messages_rev ON messages (rev)')
  sql.exec(`
    CREATE TABLE images (
      seq INTEGER PRIMARY KEY REFERENCES messages (seq),
      thumbnail BLOB NOT NULL,
      image BLOB NOT NULL
    ) STRICT
  `)
  sql.exec(`
    CREATE TABLE previews (
      seq INTEGER PRIMARY KEY REFERENCES messages (seq),
      body TEXT NOT NULL
    ) STRICT
  `)
  sql.exec(`
    CREATE TABLE push_subscriptions (
      pass_id INTEGER PRIMARY KEY REFERENCES passes (id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      origin TEXT NOT NULL,
      fallback TEXT NOT NULL,
      notified_seq INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      retry_at INTEGER,
      gone INTEGER NOT NULL DEFAULT 0 CHECK (gone IN (0, 1))
    ) STRICT
  `)
  sql.exec(`
    CREATE TABLE push_tokens (
      audience TEXT PRIMARY KEY,
      header TEXT NOT NULL,
      issued_at INTEGER NOT NULL
    ) STRICT, WITHOUT ROWID
  `)
  sql.exec(`
    CREATE TRIGGER messages_inserted AFTER INSERT ON messages BEGIN
      UPDATE room SET used = used + 200 + length(NEW.body) + COALESCE(length(NEW.reactions), 0);
    END
  `)
  sql.exec(`
    CREATE TRIGGER messages_updated AFTER UPDATE OF body, reactions ON messages BEGIN
      UPDATE room SET used = used
        + length(NEW.body) + COALESCE(length(NEW.reactions), 0)
        - length(OLD.body) - COALESCE(length(OLD.reactions), 0);
    END
  `)
  sql.exec(`
    CREATE TRIGGER images_inserted AFTER INSERT ON images BEGIN
      UPDATE room SET used = used + length(NEW.thumbnail) + length(NEW.image);
    END
  `)
  sql.exec(`
    CREATE TRIGGER images_deleted AFTER DELETE ON images BEGIN
      UPDATE room SET used = used - length(OLD.thumbnail) - length(OLD.image);
    END
  `)
  sql.exec(`
    CREATE TRIGGER icons_updated AFTER UPDATE OF icon ON users BEGIN
      UPDATE room SET used = used + COALESCE(length(NEW.icon), 0) - COALESCE(length(OLD.icon), 0);
    END
  `)
}

export const ROOM_MIGRATIONS: readonly Migration[] = [initial]

export function schemaVersion(storage: DurableObjectStorage): number {
  return storage.kv.get<number>('schema_version') ?? 0
}

export function migrate(storage: DurableObjectStorage, migrations: readonly Migration[] = ROOM_MIGRATIONS): number {
  const current = schemaVersion(storage)
  if (current > migrations.length)
    throw new Error(`Room schema version ${current} is newer than this code (${migrations.length})`)
  if (current === migrations.length)
    return current
  storage.transactionSync(() => {
    for (const migration of migrations.slice(current))
      migration(storage.sql)
    storage.kv.put('schema_version', migrations.length)
  })
  return migrations.length
}
