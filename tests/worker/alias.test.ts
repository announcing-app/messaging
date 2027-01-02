import type { ApiErrorBody, AuthOptionsResponse, RoomAddressResponse, SiteResponse } from '../../src/shared/api.ts'
import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeUserHandle } from '../../src/shared/handle.ts'
import { addEntry } from '../../src/worker/directory.ts'
import { Room } from '../../src/worker/room/index.ts'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import {
  addMember,
  BASE_ORIGIN,
  Browser,
  ChatSocket,
  connect,
  enter,
  invite,
  join,
  NO_LINKS,
  openRoom,
  operate,
  roomOrigin,
  setPassphrase,
  upgrade,
} from './support/client.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

async function room() {
  const owner = new Browser()
  const authenticator = new SoftAuthenticator()
  const { roomId } = await openRoom(owner, authenticator)
  await setPassphrase(owner, roomId)
  return {
    owner,
    authenticator,
    roomId,
    passes: () => runInDurableObject(exports.Room.getByName(roomId), (_, state) =>
      state.storage.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM passes').one().n),
  }
}

describe('a room with an address of its own', () => {
  it('is reached there, and sends visitors of the first address on', async () => {
    const { owner, authenticator, roomId } = await room()
    expect(await operate({ do: 'alias', room: roomId, alias: 'Lunch-Club' })).toEqual({
      ok: true,
      value: { id: roomId, alias: 'lunch-club' },
    })

    expect(await owner.site(roomId)).toMatchObject({
      status: 200,
      body: {
        kind: 'moved',
        label: 'lunch-club',
      },
    })
    expect(owner.pass(roomId)).toBeUndefined()
    expect(await owner.get<ApiErrorBody>(`${roomOrigin(roomId)}/api/room/passes`)).toMatchObject({
      status: 404,
      body: { error: 'room_not_found' },
    })

    expect((await owner.site('lunch-club')).body).toEqual({
      kind: 'room',
      roomId,
      session: null,
      legal: NO_LINKS,
    })
    const entered = await enter(owner, authenticator, 'lunch-club')
    expect(entered.status).toBe(200)
    expect(entered.body.session.admin).toBe(true)
    expect((await owner.site('lunch-club')).body).toMatchObject({
      kind: 'room',
      roomId,
      session: { admin: true },
    })
  })

  it('makes everybody enter again, and tells the pages that are open', async () => {
    const { owner, roomId, passes } = await room()
    const guest = await addMember(owner, roomId)
    const sockets = [await connect(owner, roomId), await connect(guest.browser, roomId)]
    for (const socket of sockets)
      await socket.expect('hello')
    expect(await passes()).toBe(2)

    await operate({ do: 'alias', room: roomId, alias: 'tea' })
    for (const socket of sockets) {
      expect(await socket.expect('closed')).toEqual({ t: 'closed', reason: 'moved' })
      expect(await socket.closed).toBe(4421)
    }
    expect(await passes()).toBe(0)
    const late = await connect(owner, roomId)
    expect(await late.expect('closed')).toEqual({ t: 'closed', reason: 'moved' })
  })

  it('still takes the invitations that were sent before', async () => {
    const { owner, roomId } = await room()
    const pending = await invite(owner, roomId)
    await operate({ do: 'alias', room: roomId, alias: 'choir' })
    const guest = new Browser()
    expect((await join(guest, new SoftAuthenticator(), 'choir', pending)).status).toBe(200)
    expect((await guest.site('choir')).body).toMatchObject({
      kind: 'room',
      session: { userId: pending.userId },
    })
  })

  it('goes back to the first address when the other one is taken away', async () => {
    const { owner, authenticator, roomId, passes } = await room()
    await operate({ do: 'alias', room: roomId, alias: 'hikers' })
    await enter(owner, authenticator, 'hikers')
    const socket = await connect(owner, 'hikers')
    await socket.expect('hello')

    expect(await operate({ do: 'alias', room: 'hikers', alias: null })).toEqual({
      ok: true,
      value: { id: roomId, alias: null },
    })
    expect(await socket.expect('closed')).toEqual({ t: 'closed', reason: 'moved' })
    expect(await passes()).toBe(0)
    expect(await owner.site('hikers')).toMatchObject({
      status: 404,
      body: { kind: 'none' },
    })
    expect((await owner.site(roomId)).body).toEqual({
      kind: 'room',
      roomId,
      session: null,
      legal: NO_LINKS,
    })
  })

  it('keeps its entry passes when the same address is set again', async () => {
    const { owner, authenticator, roomId, passes } = await room()
    await operate({ do: 'alias', room: roomId, alias: 'same' })
    await enter(owner, authenticator, 'same')
    expect((await operate({ do: 'alias', room: roomId, alias: 'same' })).ok).toBe(true)
    expect(await passes()).toBe(1)
  })

  it('cannot take an address that is in use or that is none', async () => {
    const first = await room()
    const second = await room()
    await operate({ do: 'alias', room: first.roomId, alias: 'taken' })
    for (const alias of [
      'taken',
      first.roomId,
      second.roomId,
      '',
      '-a',
      'a-',
      'a.b',
      'a b',
      'ä',
      'a'.repeat(64),
    ])
      expect((await operate({ do: 'alias', room: second.roomId, alias })).ok, alias).toBe(false)
    expect((await second.owner.site(second.roomId)).body).toMatchObject({
      kind: 'room',
      session: { admin: true },
    })

    await operate({ do: 'alias', room: first.roomId, alias: 'free-again' })
    expect((await operate({ do: 'alias', room: second.roomId, alias: 'taken' })).ok).toBe(true)
    expect((await second.owner.site('taken')).body).toMatchObject({ kind: 'room', roomId: second.roomId })
  })

  it('is never given to a new room as its first address', async () => {
    const { roomId } = await room()
    await operate({ do: 'alias', room: roomId, alias: 'k7m2p9xq' })
    const entry = {
      location: 'apac',
      now: Date.now(),
    }
    expect(await addEntry(env.DB, { id: 'k7m2p9xq', ...entry })).toBe(false)
    expect(await addEntry(env.DB, { id: roomId, ...entry })).toBe(false)
    expect(await addEntry(env.DB, { id: 'w3e5r7t9', ...entry })).toBe(true)
  })
})

describe('a page that was open when its address changed', () => {
  const asPageOf = (roomId: string) => ({ 'X-Room': roomId })

  it('is told to look again, whatever became of the address', async () => {
    const { owner, roomId } = await room()
    const other = await room()
    const ask = (label: string) => owner.request<ApiErrorBody>('POST', `${roomOrigin(label)}/api/room/auth/options`, {}, asPageOf(roomId))
    expect((await ask(roomId)).status).toBe(200)
    await operate({ do: 'alias', room: roomId, alias: 'mine' })
    expect(await ask(roomId)).toMatchObject({
      status: 409,
      body: { error: 'moved' },
    })
    expect((await ask('mine')).status).toBe(200)

    await operate({ do: 'alias', room: roomId, alias: null })
    expect(await ask('mine')).toMatchObject({
      status: 409,
      body: { error: 'moved' },
    })
    await operate({ do: 'alias', room: other.roomId, alias: 'mine' })
    expect(await ask('mine')).toMatchObject({
      status: 409,
      body: { error: 'moved' },
    })
    expect((await ask(roomId)).status).toBe(200)
  })

  it('is not connected to the room that has its address now', async () => {
    const { roomId } = await room()
    const other = await room()
    await operate({ do: 'alias', room: other.roomId, alias: 'passed-on' })
    await enter(other.owner, other.authenticator, 'passed-on')
    const wrong = await upgrade(other.owner, 'passed-on', { room: roomId })
    const socket = new ChatSocket(wrong.webSocket!)
    expect(await socket.expect('closed')).toEqual({ t: 'closed', reason: 'moved' })
    const right = await upgrade(other.owner, 'passed-on', { room: other.roomId })
    await new ChatSocket(right.webSocket!).expect('hello')
  })

  it('does not learn that its passkey is unknown from another room', async () => {
    const { authenticator, roomId } = await room()
    const other = await room()
    const visitor = new Browser()
    const origin = roomOrigin(other.roomId)
    const { options } = (await visitor.post<AuthOptionsResponse>(`${origin}/api/room/auth/options`)).body
    const credential = await authenticator.get(origin, options)
    expect(decodeUserHandle(credential.response.userHandle!)?.roomId).toBe(roomId)
    expect(await visitor.post(`${origin}/api/room/auth/finish`, { credential })).toMatchObject({
      status: 400,
      body: { error: 'verification_failed' },
    })
  })
})

describe('a change of address that failed half way', () => {
  it('is completed by giving the command again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { owner, roomId, passes } = await room()
    const socket = await connect(owner, roomId)
    await socket.expect('hello')
    const broken = vi.spyOn(Room.prototype, 'moved').mockRejectedValueOnce(new Error('no answer'))
    expect((await operate({ do: 'alias', room: roomId, alias: 'halfway' })).ok).toBe(false)
    broken.mockRestore()
    expect(await passes()).toBe(1)

    expect((await operate({ do: 'alias', room: roomId, alias: 'halfway' })).ok).toBe(true)
    expect(await passes()).toBe(0)
    expect(await socket.expect('closed')).toEqual({ t: 'closed', reason: 'moved' })
  })
})

describe('asking the base domain for a room', () => {
  it('gives the current address of a room, by its permanent name only', async () => {
    const { owner, roomId } = await room()
    const ask = (id: string) => owner.get<RoomAddressResponse & ApiErrorBody>(`${BASE_ORIGIN}/api/rooms/${id}`)
    expect((await ask(roomId)).body).toEqual({ label: roomId })
    await operate({ do: 'alias', room: roomId, alias: 'quiz' })
    expect((await ask(roomId)).body).toEqual({ label: 'quiz' })
    expect(await ask('quiz')).toMatchObject({
      status: 404,
      body: { error: 'room_not_found' },
    })
    await operate({ do: 'delete', room: 'quiz' })
    expect(await ask(roomId)).toMatchObject({
      status: 404,
      body: { error: 'room_not_found' },
    })
    expect((await owner.get<SiteResponse>(`${roomOrigin('quiz')}/api/site`)).body).toEqual({ kind: 'none' })
  })

  it('does not call a room gone while the room itself is still there', async () => {
    const { owner, roomId } = await room()
    await env.DB.prepare('DELETE FROM rooms WHERE id = ?').bind(roomId).run()
    expect(await owner.get(`${BASE_ORIGIN}/api/rooms/${roomId}`)).toMatchObject({
      status: 503,
      body: { error: 'unavailable' },
    })
    await exports.Room.getByName(roomId).erase()
    expect(await owner.get(`${BASE_ORIGIN}/api/rooms/${roomId}`)).toMatchObject({
      status: 404,
      body: { error: 'room_not_found' },
    })
  })

  it('is not answered elsewhere', async () => {
    const { owner, roomId } = await room()
    expect(await owner.get(`${roomOrigin(roomId)}/api/rooms/${roomId}`)).toMatchObject({
      status: 404,
      body: { error: 'not_found' },
    })
  })
})
