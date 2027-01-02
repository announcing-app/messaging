import type { ApiErrorBody } from '../../src/shared/api.ts'
import type { PushKeyResponse, PushMessage } from '../../src/shared/push.ts'
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NOTICE_PERIOD, QUIET_PERIOD } from '../../src/shared/lifetime.ts'
import { ERASE_RETRY } from '../../src/worker/room/index.ts'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import { SoftPushService } from '../support/push/core.ts'
import {
  addMember,
  admin,
  adminState,
  Browser,
  connect,
  createRoom,
  enter,
  messageId,
  newImage,
  NO_LINKS,
  openRoom,
  roomOrigin,
  sealedBody,
  sendImage,
  setPassphrase,
} from './support/client.ts'

const DAY = 24 * 60 * 60 * 1000

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function setClock(now: number): void {
  vi.useFakeTimers({
    now,
    toFake: ['Date'],
  })
}

function watch(roomId: string) {
  const stub = exports.Room.getByName(roomId)
  return {
    stub,
    tick: async (now: number) => {
      setClock(now)
      await runDurableObjectAlarm(stub)
    },
    alarmAt: () => runInDurableObject(stub, (_, state) => state.storage.getAlarm()),
    tables: () => runInDurableObject(stub, (_, state) => state.storage.sql.exec(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'`,
    ).toArray()),
    kinds: () => runInDurableObject(stub, (_, state) => state.storage.sql.exec<{ kind: string }>(
      'SELECT kind FROM messages ORDER BY seq',
    ).toArray().map(row => row.kind)),
    listed: async () => await env.DB.prepare('SELECT 1 FROM rooms WHERE id = ?').bind(roomId).first() !== null,
  }
}

async function write(browser: Browser, roomId: string): Promise<string> {
  const socket = await connect(browser, roomId)
  await socket.expect('hello')
  const id = messageId()
  socket.send({
    t: 'send',
    id,
    body: sealedBody(),
  })
  await socket.expect('message')
  socket.close()
  return id
}

async function opened(start: number) {
  setClock(start)
  const owner = new Browser()
  const authenticator = new SoftAuthenticator()
  const { roomId } = await openRoom(owner, authenticator)
  await setPassphrase(owner, roomId)
  return {
    owner,
    authenticator,
    roomId,
    ...watch(roomId),
  }
}

describe('a room that was never set up', () => {
  it('is deleted when its setup link expires, and leaves nothing behind', async () => {
    const start = Date.now()
    setClock(start)
    const browser = new Browser()
    const { roomId } = await createRoom(browser)
    const { tick, alarmAt, tables, listed } = watch(roomId)
    expect(await alarmAt()).toBe(start + DAY)

    await tick(start + DAY - 1)
    expect(await listed()).toBe(true)
    expect(await alarmAt()).toBe(start + DAY)

    await tick(start + DAY)
    expect(await listed()).toBe(false)
    expect(await tables()).toEqual([])
    expect(await alarmAt()).toBeNull()
    expect(await browser.site(roomId)).toMatchObject({
      status: 404,
      body: { kind: 'none' },
    })
  })
})

describe('a room that nobody else joined', () => {
  it('warns its creator after 23 days and is deleted after 30', async () => {
    const start = Date.now()
    const { owner, authenticator, roomId, tick, alarmAt, tables, kinds, listed } = await opened(start)
    expect((await adminState(owner, roomId)).body.deletion).toEqual({ reason: 'unjoined', at: start + 30 * DAY })
    await write(owner, roomId)
    await tick(start + DAY)
    expect(await alarmAt()).toBe(start + 23 * DAY)

    await tick(start + 23 * DAY - 1)
    expect(await kinds()).toEqual(['text'])
    const socket = await connect(owner, roomId)
    await socket.expect('hello')
    await tick(start + 23 * DAY)
    expect((await socket.expect('message')).message).toMatchObject({
      kind: 'unjoined',
      sender: null,
      target: null,
      body: null,
      sentAt: start + 23 * DAY,
    })
    expect(await alarmAt()).toBe(start + 30 * DAY)

    await enter(owner, authenticator, roomId)
    expect((await adminState(owner, roomId)).body.deletion).toEqual({ reason: 'unjoined', at: start + 30 * DAY })
    await write(owner, roomId)
    await tick(start + 30 * DAY - 1)
    expect(await kinds()).toEqual(['text', 'unjoined', 'text'])
    expect(await listed()).toBe(true)

    await tick(start + 30 * DAY)
    expect(await listed()).toBe(false)
    expect(await tables()).toEqual([])
  })

  it('gives the full week when the warning comes late', async () => {
    const start = Date.now()
    const { tick, alarmAt, listed } = await opened(start)
    await tick(start + 40 * DAY)
    expect(await listed()).toBe(true)
    expect(await alarmAt()).toBe(start + 47 * DAY)
    await tick(start + 47 * DAY - 1)
    expect(await listed()).toBe(true)
    await tick(start + 47 * DAY)
    expect(await listed()).toBe(false)
  })

  it('stays when somebody joins after the warning, even if they leave again', async () => {
    const start = Date.now()
    const { owner, authenticator, roomId, tick, alarmAt, listed } = await opened(start)
    await tick(start + 23 * DAY)
    setClock(start + 29 * DAY)
    await enter(owner, authenticator, roomId)
    const guest = await addMember(owner, roomId)
    expect((await adminState(owner, roomId)).body.deletion).toBeNull()
    expect((await admin(owner, roomId, 'members/suspend', { userId: guest.userId })).status).toBe(200)

    await tick(start + 30 * DAY)
    expect(await listed()).toBe(true)
    expect(await alarmAt()).toBe(start + QUIET_PERIOD.idle)
  })

  it('is not saved by an invitation that was not used', async () => {
    const start = Date.now()
    const { owner, roomId, tick, listed } = await opened(start)
    await admin(owner, roomId, 'invites', {})
    await tick(start + 23 * DAY)
    await tick(start + 30 * DAY)
    expect(await listed()).toBe(false)
  })
})

describe('a room in which nobody writes', () => {
  async function shared(start: number) {
    const room = await opened(start)
    const guest = await addMember(room.owner, room.roomId)
    return { ...room, guest }
  }

  it('is warned after six months and deleted a month later', async () => {
    const start = Date.now()
    const { owner, authenticator, roomId, guest, tick, alarmAt, tables, kinds, listed } = await shared(start)
    const written = start + 10 * DAY
    setClock(written)
    await write(guest.browser, roomId)

    await tick(start + 23 * DAY)
    expect(await alarmAt()).toBe(written + 184 * DAY)
    await tick(written + 184 * DAY - 1)
    expect(await kinds()).toEqual(['joined', 'text'])

    const warned = written + 184 * DAY + 5000
    await tick(warned)
    expect(await kinds()).toEqual(['joined', 'text', 'idle'])
    expect(await alarmAt()).toBe(warned + 31 * DAY)
    await enter(owner, authenticator, roomId)
    expect((await adminState(owner, roomId)).body.deletion).toEqual({ reason: 'idle', at: warned + 31 * DAY })

    await tick(warned + 31 * DAY - 1)
    expect(await kinds()).toEqual(['joined', 'text', 'idle'])
    expect(await listed()).toBe(true)
    await tick(warned + 31 * DAY)
    expect(await listed()).toBe(false)
    expect(await tables()).toEqual([])
  })

  it('counts from its creation when nobody has written anything', async () => {
    const start = Date.now()
    const { tick, alarmAt, kinds } = await shared(start)
    await tick(start + DAY)
    expect(await alarmAt()).toBe(start + 184 * DAY)
    await tick(start + 184 * DAY)
    expect(await kinds()).toEqual(['joined', 'idle'])
  })

  it.each([
    [
      'a message',
      async (browser: Browser, roomId: string) => void await write(browser, roomId),
    ],
    [
      'an image',
      async (browser: Browser, roomId: string) => void await sendImage(browser, roomId, newImage()),
    ],
    [
      'a message that was unsent',
      async (browser: Browser, roomId: string) => {
        const id = await write(browser, roomId)
        await browser.post(`${roomOrigin(roomId)}/api/room/messages/delete`, {
          ids: [id],
        })
      },
    ],
  ])('starts over with %s', async (_, use) => {
    const start = Date.now()
    const { owner, roomId, tick, alarmAt, kinds } = await shared(start)
    await tick(start + 184 * DAY)
    const back = start + 200 * DAY
    setClock(back)
    await use(owner, roomId)
    await tick(start + (184 + 31) * DAY)
    expect(await alarmAt()).toBe(back + 184 * DAY)
    await tick(back + 184 * DAY)
    expect((await kinds()).filter(kind => kind === 'idle')).toHaveLength(2)
    expect(await alarmAt()).toBe(back + (184 + 31) * DAY)
  })

  it('does not take reading, reacting, entering or joining for use', async () => {
    const start = Date.now()
    const { owner, authenticator, roomId, tick, alarmAt } = await shared(start)
    const id = await write(owner, roomId)
    setClock(start + 100 * DAY)
    const socket = await connect(owner, roomId)
    const { messages } = await socket.expect('hello')
    socket.send({ t: 'read', seq: messages.at(-1)!.seq })
    socket.send({
      t: 'react',
      id,
      body: 'r'.repeat(124),
    })
    await socket.expect('message')
    socket.close()
    await enter(owner, authenticator, roomId)
    await addMember(owner, roomId)
    await tick(start + 100 * DAY)
    expect(await alarmAt()).toBe(start + 184 * DAY)
  })

  it('is warned on every device that asked for notifications, those of the last writer included', async () => {
    const start = Date.now()
    const service = new SoftPushService()
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => service.handle(new Request(input as string, init as RequestInit)))
    const { owner, roomId, guest, tick, alarmAt } = await shared(start)
    const origin = roomOrigin(roomId)
    const subscribe = async (browser: Browser) => {
      const { publicKey } = (await browser.get<PushKeyResponse>(`${origin}/api/room/push`)).body
      const subscription = await service.subscribe(publicKey)
      expect((await browser.post<ApiErrorBody>(`${origin}/api/room/push`, { ...subscription, fallback: 'New message' })).status).toBe(200)
      return subscription.endpoint
    }
    const phones = [await subscribe(owner), await subscribe(guest.browser)]
    await write(guest.browser, roomId)
    await vi.waitFor(() => expect(service.received(phones[0]!)).toHaveLength(1))

    const warned = start + 184 * DAY
    await tick(warned)
    for (const [index, phone] of phones.entries()) {
      const push = service.received(phone).at(-1)!
      expect((JSON.parse(push.text) as PushMessage).notification).toMatchObject({
        body: 'New message',
        data: {
          kind: 'idle',
          sentAt: warned,
          preview: null,
          sender: null,
          unread: index === 0
            ? 3
            : 1,
        },
      })
      expect(push.ttl).toBe(28 * 24 * 60 * 60)
    }
    expect(service.problems).toEqual([])
    expect(await alarmAt()).toBe(warned + NOTICE_PERIOD.idle)
  })

  it('keeps trying to warn a device until the room is gone', async () => {
    const start = Date.now()
    const service = new SoftPushService()
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => service.handle(new Request(input as string, init as RequestInit)))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { owner, roomId, tick, alarmAt } = await shared(start)
    const origin = roomOrigin(roomId)
    const { publicKey } = (await owner.get<PushKeyResponse>(`${origin}/api/room/push`)).body
    const { endpoint, ...keys } = await service.subscribe(publicKey)
    await owner.post(`${origin}/api/room/push`, { endpoint, ...keys, fallback: 'New message' })

    const warned = start + 184 * DAY
    service.answer(endpoint, ...Array.from({ length: 7 }, () => ({ status: 503 })))
    for (let now = warned; service.received(endpoint).length === 0; now = (await alarmAt())!) {
      expect(now).toBeLessThan(warned + 5 * DAY)
      await tick(now)
    }
    expect(service.planned(endpoint)).toBe(0)
    expect(await alarmAt()).toBe(warned + 31 * DAY)
  })

  it('keeps its own date while the alarm is used for notifications', async () => {
    const start = Date.now()
    const service = new SoftPushService()
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => service.handle(new Request(input as string, init as RequestInit)))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { owner, roomId, guest, tick, alarmAt } = await shared(start)
    const origin = roomOrigin(roomId)
    const { publicKey } = (await owner.get<PushKeyResponse>(`${origin}/api/room/push`)).body
    const subscription = await service.subscribe(publicKey)
    await owner.post(`${origin}/api/room/push`, { ...subscription, fallback: 'New message' })
    service.answer(subscription.endpoint, { status: 503 })

    await write(guest.browser, roomId)
    await vi.waitFor(async () => {
      const at = await alarmAt()
      expect(at).toBeGreaterThanOrEqual(start + 30_000)
      expect(at).toBeLessThan(start + 60_000)
    })
    await tick(start + 60_000)
    expect(service.received(subscription.endpoint)).toHaveLength(1)
    expect(await alarmAt()).toBe(start + 184 * DAY)
  })
})

describe('an admin who deletes the room', () => {
  async function shared() {
    const room = await opened(Date.now())
    const guest = await addMember(room.owner, room.roomId)
    return {
      ...room,
      guest,
      remove: (browser: Browser) => browser.post<ApiErrorBody>(`${roomOrigin(room.roomId)}/api/room/admin/delete`),
    }
  }

  it('takes everything away at once, for everybody', async () => {
    const { owner, guest, roomId, remove, tables, listed, alarmAt } = await shared()
    await write(owner, roomId)
    const sockets = [await connect(owner, roomId), await connect(guest.browser, roomId)]
    for (const socket of sockets)
      await socket.expect('hello')

    const reply = await remove(owner)
    expect(reply.status).toBe(200)
    expect(reply.setCookie[0]).toMatch(/^__Host-pass=;.*Max-Age=0/)
    for (const socket of sockets)
      expect(await socket.expect('closed')).toEqual({ t: 'closed', reason: 'deleted' })
    expect(await listed()).toBe(false)
    expect(await tables()).toEqual([])
    expect(await alarmAt()).toBeNull()

    expect(guest.browser.pass(roomId)).toBeDefined()
    expect((await guest.browser.site(roomId)).body).toEqual({ kind: 'none' })
    expect(guest.browser.pass(roomId)).toBeUndefined()
    expect(await guest.browser.get(`${roomOrigin(roomId)}/api/room/passes`)).toMatchObject({
      status: 404,
      body: { error: 'room_not_found' },
    })
    expect(await tables()).toEqual([])
  })

  it('needs the role and a passkey used within ten minutes', async () => {
    const { owner, authenticator, guest, roomId, remove, listed } = await shared()
    expect(await remove(new Browser())).toMatchObject({
      status: 401,
      body: { error: 'not_entered' },
    })
    expect(await remove(guest.browser)).toMatchObject({
      status: 403,
      body: { error: 'forbidden' },
    })
    setClock(Date.now() + 10 * 60 * 1000)
    expect(await remove(owner)).toMatchObject({
      status: 403,
      body: { error: 'auth_required' },
    })
    expect(await listed()).toBe(true)
    await enter(owner, authenticator, roomId)
    expect((await remove(owner)).status).toBe(200)
    expect(await listed()).toBe(false)
  })

  it('is refused by a page of another room', async () => {
    const { owner, roomId, listed } = await shared()
    const reply = await owner.post(`${roomOrigin(roomId)}/api/room/admin/delete`, {}, {
      Origin: roomOrigin('w3e5r7t9'),
    })
    expect(reply).toMatchObject({
      status: 403,
      body: { error: 'bad_origin' },
    })
    expect(await listed()).toBe(true)
  })

  it('closes the room even while the directory does not answer, and finishes later', async () => {
    const { owner, guest, roomId, stub, remove, tables, listed, tick, alarmAt } = await shared()
    const problems = vi.spyOn(console, 'error').mockImplementation(() => {})
    const now = Date.now()
    setClock(now)
    const prepare = env.DB.prepare.bind(env.DB)
    const outage = vi.spyOn(env.DB, 'prepare').mockImplementation((query) => {
      if (query.startsWith('DELETE FROM rooms'))
        throw new Error('D1 is down')
      return prepare(query)
    })
    expect((await remove(owner)).status).toBe(200)
    expect(problems).toHaveBeenCalledOnce()
    outage.mockRestore()
    expect(await listed()).toBe(true)
    expect(await tables()).not.toEqual([])

    await evictDurableObject(stub)
    expect((await guest.browser.site(roomId)).body).toEqual({
      kind: 'room',
      roomId,
      session: null,
      legal: NO_LINKS,
    })
    expect((await guest.browser.post<ApiErrorBody>(`${roomOrigin(roomId)}/api/room/auth/options`)).body.error).toBe('room_not_found')
    expect(await alarmAt()).toBe(now + ERASE_RETRY)
    await tick(now + ERASE_RETRY)
    expect(await listed()).toBe(false)
    expect(await tables()).toEqual([])
  })
})

describe('the object of a room', () => {
  it('stores nothing until the room is created', async () => {
    const { stub, tables, alarmAt } = watch('k7m2p9xq')
    expect(await stub.schemaVersion()).toBe(0)
    expect(await stub.session('t'.repeat(43))).toEqual({ session: null, renew: false })
    expect(await stub.authOptions({ passToken: undefined, rpId: 'app.localhost' })).toEqual({ ok: false, error: 'room_not_found' })
    expect(await stub.adminState('t'.repeat(43))).toEqual({ ok: false, error: 'not_entered' })
    expect(await stub.invitePeek('i'.repeat(43))).toEqual({ ok: false, error: 'invite_unavailable' })
    await runDurableObjectAlarm(stub)
    expect(await tables()).toEqual([])
    expect(await alarmAt()).toBeNull()
  })

  it('sets its alarm when it has none, for rooms from before the rules', async () => {
    const start = Date.now()
    const { owner, roomId, stub, alarmAt } = await opened(start)
    await runInDurableObject(stub, (_, state) => state.storage.deleteAlarm())
    await evictDurableObject(stub)
    await owner.site(roomId)
    expect(await alarmAt()).toBe(start + 23 * DAY)
  })

  it('does not bring the alarm forward or back when it wakes up again', async () => {
    const start = Date.now()
    const { owner, roomId, stub, alarmAt } = await opened(start)
    await evictDurableObject(stub)
    await owner.site(roomId)
    expect(await alarmAt()).toBe(start + DAY)
  })

  it('never says that a room is deleted unless it is the room itself that says so', async () => {
    const { owner, roomId, stub } = await opened(Date.now())
    await stub.erase()
    const late = await connect(owner, roomId)
    expect(await late.expect('closed')).toEqual({ t: 'closed', reason: 'moved' })
    expect(await late.closed).toBe(4421)
  })

  it('takes over a room that the version before the rules made', async () => {
    const start = Date.now()
    const { owner, roomId, stub, alarmAt } = await opened(start)
    const guest = await addMember(owner, roomId)
    await write(guest.browser, roomId)
    await runInDurableObject(stub, async (_, state) => {
      const { sql, kv } = state.storage
      sql.exec('ALTER TABLE users DROP COLUMN wrote_at')
      for (const column of ['capacity_fixed', 'closed_at', 'alias'])
        sql.exec(`ALTER TABLE room DROP COLUMN ${column}`)
      kv.put('schema_version', 10)
      await state.storage.deleteAlarm()
    })
    await evictDurableObject(stub)
    expect((await owner.site(roomId)).body).toMatchObject({
      session: { admin: true },
    })
    expect(await alarmAt()).toBe(start + QUIET_PERIOD.idle)
    const writers = await runInDurableObject(stub, (_, state) =>
      state.storage.sql.exec<{ id: string }>('SELECT id FROM users WHERE wrote_at IS NOT NULL').toArray().map(row => row.id))
    expect(writers).toEqual([guest.userId])
  })
})
