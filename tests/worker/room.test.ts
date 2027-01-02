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
    expect((await room.create({ roomId: 'k7m2p9xq', name: 'Lunch', setupHash: 'one' })).ok).toBe(true)
    expect(await room.schemaVersion()).toBe(ROOM_MIGRATIONS.length)
    expect(await room.create({ roomId: 'k7m2p9xq', name: 'Dinner', setupHash: 'another' })).toEqual({ ok: false, error: 'room_exists' })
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
