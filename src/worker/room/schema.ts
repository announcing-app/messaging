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

export const ROOM_MIGRATIONS: readonly Migration[] = [
  initial,
  members,
  joining,
  messages,
  passIds,
  systemMessages,
  reactions,
  profiles,
]

export function migrate(storage: DurableObjectStorage, migrations: readonly Migration[] = ROOM_MIGRATIONS): number {
  const current = storage.kv.get<number>('schema_version') ?? 0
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
