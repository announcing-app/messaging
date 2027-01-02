import type { AdminState, SiteResponse } from '../../src/shared/api.ts'
import type { OperatorCommand, OperatorResult, RoomReport } from '../../src/shared/operator.ts'
import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COMMAND_LIFETIME, NO_SUCH_ROOM } from '../../src/shared/operator.ts'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import {
  addMember,
  adminState,
  BASE_ORIGIN,
  Browser,
  connect,
  invite,
  messageId,
  newImage,
  NO_LINKS,
  openRoom,
  operate,
  roomOrigin,
  runSchedule,
  sealedBody,
  sealedBytes,
  sendImage,
  setPassphrase,
} from './support/client.ts'

const DAY = 24 * 60 * 60 * 1000

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function room() {
  const owner = new Browser()
  const { roomId } = await openRoom(owner, new SoftAuthenticator())
  await setPassphrase(owner, roomId)
  return {
    owner,
    roomId,
    storage: async () => (await adminState(owner, roomId)).body.storage,
  }
}

async function write(browser: Browser, roomId: string): Promise<number> {
  const socket = await connect(browser, roomId)
  await socket.expect('hello')
  socket.send({
    t: 'send',
    id: messageId(),
    body: sealedBody(),
  })
  const { message } = await socket.expect('message')
  socket.close()
  return message.sentAt
}

describe('the commands of the operator', () => {
  it('describe the service', async () => {
    const before = await operate({ do: 'status' }) as { value: { rooms: number, today: number } }
    await room()
    await operate({ do: 'limits', roomsPerDay: 50 })
    expect(await operate({ do: 'status' })).toEqual({
      ok: true,
      value: {
        rooms: before.value.rooms + 1,
        today: before.value.today + 1,
        creation: 'open',
        roomsPerDay: 50,
        roomsPerAddress: 10,
        challenge: false,
        alerts: false,
        legal: NO_LINKS,
      },
    })
  })

  it('describe a room without anything its members wrote', async () => {
    const { owner, roomId } = await room()
    const guest = await addMember(owner, roomId)
    await invite(owner, roomId)
    const writtenAt = await write(guest.browser, roomId)
    await operate({ do: 'alias', room: roomId, alias: 'shown' })
    const { value } = await operate({ do: 'show', room: 'SHOWN' }) as { value: RoomReport }
    expect(value).toEqual({
      id: roomId,
      alias: 'shown',
      location: 'apac',
      createdAt: expect.any(Number) as number,
      ready: true,
      members: { active: 2, invited: 1, suspended: 0 },
      storage: { used: 488, capacity: 50_000_000, expands: true },
      lastWrittenAt: writtenAt,
      next: { act: 'notify', at: writtenAt + 184 * DAY },
    })
  })

  it('delete a room', async () => {
    const { owner, roomId } = await room()
    const socket = await connect(owner, roomId)
    await socket.expect('hello')
    expect(await operate({ do: 'delete', room: roomId })).toEqual({
      ok: true,
      value: { id: roomId },
    })
    expect(await socket.expect('closed')).toEqual({ t: 'closed', reason: 'deleted' })
    expect((await owner.site(roomId)).status).toBe(404)
    expect(await exports.Room.getByName(roomId).schemaVersion()).toBe(0)
    expect(await operate({ do: 'delete', room: roomId })).toEqual({ ok: false, error: 'There is no such room.' })
  })

  it('clear an entry of the directory that leads nowhere', async () => {
    await env.DB.prepare(`INSERT INTO rooms (id, created_at) VALUES ('w3e5r7t9', 1)`).run()
    expect((await operate({ do: 'show', room: 'w3e5r7t9' })).ok).toBe(false)
    expect((await operate({ do: 'capacity', room: 'w3e5r7t9', capacity: 10_000_000 })).ok).toBe(false)
    expect((await operate({ do: 'delete', room: 'w3e5r7t9' })).ok).toBe(true)
    expect(await env.DB.prepare(`SELECT 1 FROM rooms WHERE id = 'w3e5r7t9'`).first()).toBeNull()
  })

  it('set the capacity of a room, for good', async () => {
    const { owner, roomId, storage } = await room()
    const guest = await addMember(owner, roomId)
    await write(owner, roomId)
    await write(guest.browser, roomId)
    expect(await operate({ do: 'capacity', room: roomId, capacity: 1_000_000 })).toEqual({
      ok: true,
      value: { used: 776, capacity: 1_000_000, expands: false },
    })
    expect(await storage()).toEqual({ used: 776, capacity: 1_000_000, expands: false })
    const large = newImage({
      image: sealedBytes(998_000),
    })
    expect((await sendImage(owner, roomId, large)).body.error).toBeUndefined()
    expect((await sendImage(owner, roomId, newImage())).body.error).toBe('storage_full')

    const now = Date.now()
    vi.useFakeTimers({
      now: now + 8 * DAY,
      toFake: ['Date'],
    })
    await write(owner, roomId)
    expect((await operate({ do: 'show', room: roomId }) as { value: RoomReport }).value.storage.capacity).toBe(1_000_000)
    for (const capacity of [
      0,
      999_999,
      1.5,
      5_000_000_001,
      '9000000' as unknown as number,
    ])
      expect((await operate({ do: 'capacity', room: roomId, capacity })).ok, String(capacity)).toBe(false)
  })

  it('send alerts only to an address that works', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const requests = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }))
    for (const url of [
      'http://hooks.example/',
      'hooks.example',
      'https://',
      7 as unknown as string,
    ])
      expect((await operate({ do: 'alerts', url })).ok, String(url)).toBe(false)
    expect(requests).not.toHaveBeenCalled()
    expect(await operate({ do: 'alerts', url: 'https://hooks.example/' })).toMatchObject({
      ok: false,
      error: expect.stringContaining('did not accept') as string,
    })
    expect(await operate({ do: 'alerts', url: null })).toEqual({ ok: true, value: null })
  })

  it('link to the terms of use and the privacy policy, everywhere at once', async () => {
    const { owner, roomId } = await room()
    const shown = async () => [
      (await owner.get<SiteResponse>(`${BASE_ORIGIN}/api/site`)).body,
      (await owner.site(roomId)).body,
      (await new Browser().site(roomId)).body,
    ].map(site => 'legal' in site && site.legal)
    const both = { terms: 'https://example.org/terms', privacy: 'https://example.org/privacy' }
    expect(await operate({ do: 'legal', links: both })).toEqual({ ok: true, value: null })
    expect(await shown()).toEqual([both, both, both])
    expect(await operate({ do: 'status' })).toMatchObject({
      value: { legal: both },
    })

    for (const terms of [
      'http://example.org/',
      'javascript:alert(1)',
      '',
      7 as unknown as string,
    ]) {
      expect((await operate({
        do: 'legal',
        links: { terms, privacy: null },
      })).ok, String(terms)).toBe(false)
    }
    expect((await operate('{"do":"legal"}')).ok).toBe(false)
    expect((await operate('{"do":"legal","links":{"terms":"https://example.org/"}}')).ok).toBe(false)
    expect(await shown()).toEqual([both, both, both])

    const one = { terms: null, privacy: both.privacy }
    await operate({ do: 'legal', links: one })
    expect(await shown()).toEqual([one, one, one])
    await operate({ do: 'legal', links: NO_LINKS })
    expect(await shown()).toEqual([NO_LINKS, NO_LINKS, NO_LINKS])
  })

  it('refuse what they do not understand', async () => {
    const malformed: unknown[] = [
      'not json',
      '[]',
      '{}',
      '{"do":"constructor"}',
      '{"do":"show"}',
      '{"do":"show","room":7}',
      '{"do":"creation","mode":"closed"}',
      '{"do":"limits","roomsPerDay":0}',
      '{"do":"limits","roomsPerAddress":"5"}',
      '{"do":"challenge","keys":{"site":"a b","secret":"c"}}',
      '{"do":"challenge","keys":{"site":"a"}}',
      '{"do":"issue","hash":"short","uses":1,"expiresAt":9999999999999,"note":""}',
      `{"do":"issue","hash":"${'h'.repeat(43)}","uses":1,"expiresAt":1,"note":""}`,
      `{"do":"issue","hash":"${'h'.repeat(43)}","uses":0,"expiresAt":9999999999999,"note":""}`,
      `{"do":"issue","hash":"${'h'.repeat(43)}","uses":1,"expiresAt":9999999999999,"note":"${'n'.repeat(101)}"}`,
    ]
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const command of malformed)
      expect((await operate(command as string)).ok, String(command)).toBe(false)
  })
})

describe('running the commands', () => {
  async function answer(id: string): Promise<OperatorResult | null> {
    return JSON.parse(await env.DB.prepare('SELECT result FROM operations WHERE id = ?').bind(id).first<string>('result') ?? 'null') as OperatorResult | null
  }

  async function request(id: string, command: object, at = Date.now()) {
    await env.DB.prepare('INSERT INTO operations (id, command, requested_at) VALUES (?, ?, ?)').bind(id, JSON.stringify(command), at).run()
  }

  it('happens once, whoever asks for it and however often', async () => {
    const { roomId } = await room()
    const log = vi.spyOn(console, 'warn')
    log.mockClear()
    await request('one', { do: 'delete', room: roomId })
    const browsers = Array.from({ length: 5 }, () => new Browser())
    const replies = await Promise.all(browsers.map(browser => browser.post(`${BASE_ORIGIN}/api/operations`)))
    expect(replies.map(reply => [reply.status, reply.body])).toEqual(browsers.map(() => [200, {}]))
    await vi.waitFor(async () => expect(await answer('one')).toEqual({
      ok: true,
      value: { id: roomId },
    }))
    expect(log.mock.calls).toEqual([
      [`Operator command: delete ${roomId}`],
    ])
  })

  it('does not happen any more once the operator has given up', async () => {
    const { owner, roomId } = await room()
    await request('late', { do: 'delete', room: roomId }, Date.now() - COMMAND_LIFETIME)
    await operate({ do: 'status' })
    expect(await answer('late')).toBeNull()
    expect((await owner.site(roomId)).status).toBe(200)
  })

  it('is taken over when the one who started it has gone away', async () => {
    const { roomId } = await room()
    await request('stuck', { do: 'show', room: roomId })
    const claim = (at: number) => env.DB.prepare(`UPDATE operations SET started_at = ? WHERE id = 'stuck'`).bind(at).run()
    await claim(Date.now() - 1000)
    await operate({ do: 'status' })
    expect(await answer('stuck')).toBeNull()
    await claim(Date.now() - 31_000)
    await operate({ do: 'status' })
    expect(await answer('stuck')).toMatchObject({
      ok: true,
      value: { id: roomId },
    })
  })

  it('changes nothing when a command is run again', async () => {
    const { owner, roomId } = await room()
    const hash = 'again'.padEnd(43, '-')
    const commands: OperatorCommand[] = [
      {
        do: 'issue',
        hash,
        uses: 3,
        expiresAt: Date.now() + DAY,
        note: 'for two runs',
      },
      { do: 'alias', room: roomId, alias: 'run-again' },
      { do: 'capacity', room: roomId, capacity: 7_000_000 },
      { do: 'limits', roomsPerDay: 70 },
    ]
    const first: OperatorResult[] = []
    for (const command of commands)
      first.push(await operate(command))
    expect(first.every(result => result.ok)).toBe(true)
    await env.DB.prepare('UPDATE creation_codes SET uses_left = 2 WHERE hash = ?').bind(hash).run()
    expect((await owner.site(roomId)).body).toMatchObject({ kind: 'moved' })

    const second: OperatorResult[] = []
    for (const command of commands)
      second.push(await operate(command))
    expect(second).toEqual(first)
    expect(await operate({ do: 'codes' })).toMatchObject({
      value: [
        { note: 'for two runs', usesLeft: 2 },
      ],
    })
    await operate({ do: 'delete', room: roomId })
    expect(await operate({ do: 'delete', room: roomId })).toEqual({ ok: false, error: NO_SUCH_ROOM })
  })

  it('keeps the order in which the commands were given', async () => {
    const { roomId } = await room()
    const now = Date.now()
    await request('z-first', { do: 'alias', room: roomId, alias: 'ordered' }, now)
    await request('a-second', { do: 'show', room: 'ordered' }, now + 1)
    await request('b-third', { do: 'delete', room: 'ordered' }, now + 2)
    await operate({ do: 'status' })
    const { results } = await env.DB.prepare(`SELECT id, result FROM operations WHERE id IN ('z-first', 'a-second', 'b-third')`).all<{ id: string, result: string }>()
    const answers = Object.fromEntries(results.map(row => [row.id, (JSON.parse(row.result) as OperatorResult).ok]))
    expect(answers).toEqual({ 'z-first': true, 'a-second': true, 'b-third': true })
  })

  it('deletes many rooms at once, and one that is named twice only once', async () => {
    const rooms = [await room(), await room(), await room()]
    for (const [index, { roomId }] of [...rooms, rooms[0]!].entries())
      await request(`delete-${index}`, { do: 'delete', room: roomId })
    await new Browser().post(`${BASE_ORIGIN}/api/operations`)
    for (const { owner, roomId } of rooms) {
      expect((await owner.site(roomId)).status).toBe(404)
      expect(await exports.Room.getByName(roomId).schemaVersion()).toBe(0)
    }
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM operations WHERE id LIKE 'delete-%' AND result IS NULL`).first('n')).toBe(0)
  })

  it('leaves nothing behind after a day', async () => {
    await request('old', { do: 'status' }, Date.now() - 2 * DAY)
    await request('new', { do: 'status' })
    await runSchedule()
    const { results } = await env.DB.prepare(`SELECT id FROM operations WHERE id IN ('old', 'new')`).all()
    expect(results).toEqual([
      { id: 'new' },
    ])
  })

  it('takes no command from the request itself, and only works on the base domain', async () => {
    const { owner, roomId } = await room()
    const outsider = new Browser()
    expect((await outsider.post(`${BASE_ORIGIN}/api/operations`, { do: 'delete', room: roomId })).body).toEqual({})
    expect((await owner.site(roomId)).status).toBe(200)
    expect(await outsider.post(`${roomOrigin(roomId)}/api/operations`)).toMatchObject({
      status: 404,
      body: { error: 'not_found' },
    })
  })
})

describe('the capacity of a room', () => {
  async function aged(days: number, writers: number) {
    const start = Date.now()
    const clock = (now: number) => vi.useFakeTimers({
      now,
      toFake: ['Date'],
    })
    clock(start)
    const { owner, roomId } = await room()
    const guest = await addMember(owner, roomId)
    for (const browser of [owner, guest.browser].slice(0, writers))
      await write(browser, roomId)
    clock(start + days * DAY)
    return {
      owner,
      guest,
      roomId,
      report: async () => (await operate({ do: 'show', room: roomId }) as { value: RoomReport }).value.storage,
    }
  }

  it.each([
    [
      '7 days and two writers',
      7,
      2,
      500_000_000,
    ],
    [
      'less than 7 days',
      6.99,
      2,
      50_000_000,
    ],
    ['one writer', 30, 1, 50_000_000],
    ['nobody who wrote', 30, 0, 50_000_000],
  ])('after %s is as agreed', async (_, days, writers, capacity) => {
    const { report } = await aged(days, writers)
    expect(await report()).toMatchObject({ capacity, expands: capacity === 50_000_000 })
  })

  it('grows when the second member writes later, in time for the next image', async () => {
    const { owner, guest, roomId, report } = await aged(20, 1)
    await runInDurableObject(exports.Room.getByName(roomId), (_, state) => {
      state.storage.sql.exec('UPDATE room SET used = 49999999')
    })
    expect((await sendImage(owner, roomId, newImage())).body.error).toBe('storage_full')
    await write(guest.browser, roomId)
    expect((await sendImage(owner, roomId, newImage())).status).toBe(200)
    expect(await report()).toMatchObject({ capacity: 500_000_000, expands: false })
  })

  it('is told to the admin', async () => {
    const owner = new Browser()
    const { roomId } = await openRoom(owner, new SoftAuthenticator())
    expect((await owner.get<AdminState>(`${roomOrigin(roomId)}/api/room/admin`)).body.storage).toEqual({
      used: 0,
      capacity: 50_000_000,
      expands: true,
    })
  })
})
