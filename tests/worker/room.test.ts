import type { Migration } from '../../src/worker/room/schema.ts'
import { runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { migrate, ROOM_MIGRATIONS } from '../../src/worker/room/schema.ts'

const createNotes: Migration = sql => void sql.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT')
const addPinned: Migration = sql => void sql.exec('ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0')
const base = ROOM_MIGRATIONS.length
const broken: Migration = (sql) => {
  sql.exec('CREATE TABLE half_done (id INTEGER PRIMARY KEY)')
  sql.exec('THIS IS NOT SQL')
}

describe('room durable object', () => {
  it('has the current schema version once it is created', async () => {
    const room = exports.Room.getByName('k7m2p9xq')
    expect(await room.schemaVersion()).toBe(0)
    expect((await room.create({ roomId: 'k7m2p9xq', name: 'Lunch' })).ok).toBe(true)
    expect(await room.schemaVersion()).toBe(ROOM_MIGRATIONS.length)
    expect(await room.create({ roomId: 'k7m2p9xq', name: 'Dinner' })).toEqual({ ok: false, error: 'room_exists' })
  })

  it('keeps rooms isolated from each other', async () => {
    const a = exports.Room.getByName('aaaa2222')
    const b = exports.Room.getByName('bbbb3333')
    await runInDurableObject(a, (_, state) => {
      migrate(state.storage, [...ROOM_MIGRATIONS, createNotes])
      state.storage.sql.exec('INSERT INTO notes (body) VALUES (?)', 'only in a')
    })
    await runInDurableObject(b, (_, state) => {
      migrate(state.storage, [...ROOM_MIGRATIONS, createNotes])
      expect(state.storage.sql.exec('SELECT COUNT(*) AS n FROM notes').one().n).toBe(0)
    })
  })
})

describe('room schema migrations', () => {
  it('applies pending migrations once and in order', async () => {
    const room = exports.Room.getByName('migrate2')
    await runInDurableObject(room, (_, state) => {
      expect(migrate(state.storage, [...ROOM_MIGRATIONS, createNotes])).toBe(base + 1)
      state.storage.sql.exec('INSERT INTO notes (body) VALUES (?)', 'kept')
      expect(migrate(state.storage, [...ROOM_MIGRATIONS, createNotes, addPinned])).toBe(base + 2)
      expect(migrate(state.storage, [...ROOM_MIGRATIONS, createNotes, addPinned])).toBe(base + 2)
      expect(state.storage.sql.exec('SELECT body, pinned FROM notes').toArray()).toEqual([
        { body: 'kept', pinned: 0 },
      ])
    })
  })

  it('keeps the entry passes of a room made before their numbers stopped being reused', async () => {
    const room = exports.Room.getByName('migrate5')
    await runInDurableObject(room, (_, state) => {
      migrate(state.storage)
      const { sql } = state.storage
      const columns = 'token_hash, user_id, device, created_at, last_used_at'
      sql.exec('DROP TABLE passes')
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
      sql.exec(`INSERT INTO users (id, admin, created_at, position) VALUES ('u', 1, 1, 1)`)
      sql.exec(`INSERT INTO passes (id, ${columns}) VALUES (3, 'a', 'u', 'ios/safari', 10, 20), (7, 'b', 'u', 'android/chrome', 30, 40)`)
      state.storage.kv.put('schema_version', 4)

      expect(migrate(state.storage, ROOM_MIGRATIONS.slice(0, 5))).toBe(5)
      expect(sql.exec(`SELECT id, ${columns} FROM passes ORDER BY id`).toArray()).toEqual([
        {
          id: 3,
          token_hash: 'a',
          user_id: 'u',
          device: 'ios/safari',
          created_at: 10,
          last_used_at: 20,
        },
        {
          id: 7,
          token_hash: 'b',
          user_id: 'u',
          device: 'android/chrome',
          created_at: 30,
          last_used_at: 40,
        },
      ])
      sql.exec('DELETE FROM passes WHERE id = 7')
      expect(sql.exec(`INSERT INTO passes (${columns}) VALUES ('c', 'u', 'macos/safari', 50, 60) RETURNING id`).one().id).toBe(8)
      expect(sql.exec(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'passes_user'`).toArray()).toHaveLength(1)
      state.storage.kv.put('schema_version', ROOM_MIGRATIONS.length)
    })
  })

  it('rolls back a failed migration completely', async () => {
    const room = exports.Room.getByName('migrate3')
    await runInDurableObject(room, (_, state) => {
      migrate(state.storage, [...ROOM_MIGRATIONS, createNotes])
      expect(() => migrate(state.storage, [...ROOM_MIGRATIONS, createNotes, broken])).toThrow()
      const tables = state.storage.sql.exec<{ name: string }>('SELECT name FROM sqlite_master WHERE type = \'table\' AND name = \'half_done\'').toArray()
      expect(tables).toEqual([])
      expect(migrate(state.storage, [...ROOM_MIGRATIONS, createNotes, addPinned])).toBe(base + 2)
    })
  })

  it('refuses to run against a newer schema', async () => {
    const room = exports.Room.getByName('migrate4')
    await runInDurableObject(room, (_, state) => {
      migrate(state.storage, [...ROOM_MIGRATIONS, createNotes, addPinned])
      expect(() => migrate(state.storage, [...ROOM_MIGRATIONS, createNotes])).toThrow(/newer/)
    })
  })
})
