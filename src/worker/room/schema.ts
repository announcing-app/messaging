export type Migration = (sql: SqlStorage) => void

const initial: Migration = (sql) => {
  sql.exec(`
    CREATE TABLE room (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      challenge_key BLOB NOT NULL,
      setup_token_hash TEXT,
      setup_user_id TEXT,
      setup_expires_at INTEGER
    ) STRICT
  `)
  sql.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      admin INTEGER NOT NULL CHECK (admin IN (0, 1)),
      created_at INTEGER NOT NULL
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
      id INTEGER PRIMARY KEY,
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
}

const members: Migration = (sql) => {
  sql.exec(`ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'suspended'))`)
  sql.exec('ALTER TABLE users ADD COLUMN name TEXT')
  sql.exec('ALTER TABLE users ADD COLUMN position INTEGER NOT NULL DEFAULT 0')
  sql.exec('ALTER TABLE room ADD COLUMN passphrase TEXT')
  sql.exec(`
    CREATE TABLE invites (
      user_id TEXT PRIMARY KEY REFERENCES users (id),
      id TEXT NOT NULL UNIQUE,
      verifier_hash TEXT NOT NULL,
      wrapped_key TEXT NOT NULL,
      key_version INTEGER NOT NULL,
      failures INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT, WITHOUT ROWID
  `)
}

const joining: Migration = (sql) => {
  sql.exec('ALTER TABLE room ADD COLUMN joining_paused INTEGER NOT NULL DEFAULT 0 CHECK (joining_paused IN (0, 1))')
}

const messages: Migration = (sql) => {
  sql.exec('ALTER TABLE room ADD COLUMN rev INTEGER NOT NULL DEFAULT 0')
  sql.exec('ALTER TABLE users ADD COLUMN read_seq INTEGER NOT NULL DEFAULT 0')
  sql.exec(`
    CREATE TABLE messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      sender TEXT REFERENCES users (id),
      kind TEXT NOT NULL,
      body TEXT NOT NULL,
      sent_at INTEGER NOT NULL,
      rev INTEGER NOT NULL,
      deleted_at INTEGER,
      deleted_by TEXT CHECK (deleted_by IN ('sender', 'admin'))
    ) STRICT
  `)
  sql.exec('CREATE INDEX messages_rev ON messages (rev)')
}

const passIds: Migration = (sql) => {
  sql.exec(`
    CREATE TABLE passes_next (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES users (id),
      device TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER NOT NULL
    ) STRICT
  `)
  sql.exec('INSERT INTO passes_next SELECT id, token_hash, user_id, device, created_at, last_used_at FROM passes')
  sql.exec('DROP TABLE passes')
  sql.exec('ALTER TABLE passes_next RENAME TO passes')
  sql.exec('CREATE INDEX passes_user ON passes (user_id, last_used_at)')
}

const systemMessages: Migration = (sql) => {
  sql.exec('ALTER TABLE messages ADD COLUMN target TEXT REFERENCES users (id)')
}

const reactions: Migration = (sql) => {
  sql.exec('ALTER TABLE messages ADD COLUMN reactions TEXT')
}

const profiles: Migration = (sql) => {
  sql.exec('ALTER TABLE users ADD COLUMN display_name TEXT')
  sql.exec('ALTER TABLE users ADD COLUMN icon TEXT')
  sql.exec('ALTER TABLE users ADD COLUMN icon_version INTEGER NOT NULL DEFAULT 0')
}

const images: Migration = (sql) => {
  sql.exec(`
    CREATE TABLE images (
      seq INTEGER PRIMARY KEY REFERENCES messages (seq),
      thumbnail BLOB NOT NULL,
      image BLOB NOT NULL
    ) STRICT
  `)
  sql.exec('ALTER TABLE room ADD COLUMN used INTEGER NOT NULL DEFAULT 0')
  sql.exec('ALTER TABLE room ADD COLUMN capacity INTEGER NOT NULL DEFAULT 50000000')
  sql.exec(`
    UPDATE room SET used =
      (SELECT COALESCE(SUM(length(body) + COALESCE(length(reactions), 0)), 0) FROM messages)
      + (SELECT COALESCE(SUM(length(icon)), 0) FROM users)
  `)
  sql.exec(`
    CREATE TRIGGER messages_inserted AFTER INSERT ON messages BEGIN
      UPDATE room SET used = used + length(NEW.body) + COALESCE(length(NEW.reactions), 0);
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

const notifications: Migration = (sql) => {
  sql.exec('ALTER TABLE room ADD COLUMN push_public_key TEXT')
  sql.exec('ALTER TABLE room ADD COLUMN push_private_key BLOB')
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
    CREATE TABLE previews (
      seq INTEGER PRIMARY KEY REFERENCES messages (seq),
      body TEXT NOT NULL
    ) STRICT
  `)
}

const lifetime: Migration = (sql) => {
  sql.exec('ALTER TABLE users ADD COLUMN wrote_at INTEGER')
  sql.exec('UPDATE users SET wrote_at = (SELECT MIN(sent_at) FROM messages WHERE sender = users.id)')
  sql.exec('ALTER TABLE room ADD COLUMN capacity_fixed INTEGER NOT NULL DEFAULT 0 CHECK (capacity_fixed IN (0, 1))')
  sql.exec('ALTER TABLE room ADD COLUMN closed_at INTEGER')
}

const alias: Migration = (sql) => {
  sql.exec('ALTER TABLE room ADD COLUMN alias TEXT')
}

export const ROOM_MIGRATIONS: readonly Migration[] = [
  initial,
  members,
  joining,
  messages,
  passIds,
  systemMessages,
  reactions,
  profiles,
  images,
  notifications,
  lifetime,
  alias,
]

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
