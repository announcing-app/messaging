import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

describe('room directory (D1)', () => {
  it('has the migrated schema', async () => {
    await env.DB.prepare('INSERT INTO rooms (id, created_at) VALUES (?, ?)').bind('k7m2p9xq', 1).run()
    const row = await env.DB.prepare('SELECT id, created_at FROM rooms WHERE id = ?').bind('k7m2p9xq').first()
    expect(row).toEqual({ id: 'k7m2p9xq', created_at: 1 })
  })

  it('rejects a duplicate room id', async () => {
    await env.DB.prepare('INSERT INTO rooms (id, created_at) VALUES (?, ?)').bind('dup4dup5', 1).run()
    await expect(
      env.DB.prepare('INSERT INTO rooms (id, created_at) VALUES (?, ?)').bind('dup4dup5', 2).run(),
    ).rejects.toThrow(/UNIQUE|PRIMARY KEY/i)
  })
})
