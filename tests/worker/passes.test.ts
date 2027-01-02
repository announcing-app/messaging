import type { ApiErrorBody } from '../../src/shared/api.ts'
import { runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Room } from '../../src/worker/room/index.ts'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import { addMember, adminState, Browser, ChatSocket, connect, messageId, newImage, openRoom, roomOrigin, sealedBody, sendImage, setPassphrase, upgrade } from './support/client.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function room() {
  const owner = new Browser()
  const { roomId } = await openRoom(owner, new SoftAuthenticator())
  await setPassphrase(owner, roomId)
  const { userId } = (await adminState(owner, roomId)).body
  const member = await addMember(owner, roomId)
  return {
    owner,
    ownerId: userId,
    member,
    roomId,
    api: `${roomOrigin(roomId)}/api/room`,
  }
}

describe('an entry pass', () => {
  it('is needed before the room is asked anything', async () => {
    const { roomId, api } = await room()
    const stranger = new Browser()
    const calls = [
      'fetch',
      'addImage',
      'images',
      'passkeys',
      'adminState',
      'setProfile',
    ] as const
    const spies = calls.map(name => vi.spyOn(Room.prototype, name as 'images'))
    expect((await stranger.get(`${api}/passkeys`)).status).toBe(401)
    expect((await stranger.get(`${api}/images`)).status).toBe(401)
    expect((await stranger.get(`${api}/admin`)).status).toBe(401)
    expect((await stranger.post(`${api}/profile`, { displayName: null })).body).toEqual({ error: 'not_entered' })
    expect((await sendImage(stranger, roomId, newImage())).status).toBe(401)
    const refused = await upgrade(stranger, roomId)
    const socket = new ChatSocket(refused.webSocket!)
    expect(await socket.expect('closed')).toEqual({ t: 'closed', reason: 'not_entered' })
    for (const spy of spies)
      expect(spy).not.toHaveBeenCalled()
  })

  it('that is not valid leaves no connection in the room', async () => {
    const { member, roomId } = await room()
    member.browser.cookies.get(roomOrigin(roomId))!.set('__Host-pass', 'x'.repeat(43))
    const socket = new ChatSocket((await upgrade(member.browser, roomId)).webSocket!)
    expect(await socket.expect('closed')).toEqual({ t: 'closed', reason: 'not_entered' })
    const open = await runInDurableObject(exports.Room.getByName(roomId), (_, state) => state.getWebSockets().length)
    expect(open).toBe(0)
  })

  it('reaches the room only as a hash', async () => {
    const { owner, roomId, api } = await room()
    const seen: string[] = []
    const fetching = vi.spyOn(Room.prototype, 'fetch')
    const asking = vi.spyOn(Room.prototype, 'passkeys')
    const socket = await connect(owner, roomId)
    await socket.expect('hello')
    await owner.get(`${api}/passkeys`)
    seen.push(...[...(fetching.mock.calls[0]![0]).headers].flat(), JSON.stringify(asking.mock.calls[0]))
    expect(seen.length).toBeGreaterThan(2)
    expect(seen.filter(text => text.includes(owner.pass(roomId)!))).toEqual([])
    socket.close()
  })

  it('speaks only for its own member, whoever the page believes to be', async () => {
    const { owner, ownerId, member, roomId, api } = await room()
    const headers = { 'X-Member': ownerId }
    expect((await owner.request('GET', `${api}/passkeys`, undefined, headers)).status).toBe(200)
    expect(await member.browser.request('GET', `${api}/passkeys`, undefined, headers)).toMatchObject({
      status: 409,
      body: { error: 'moved' },
    })
    expect(await member.browser.post<ApiErrorBody>(`${api}/profile`, { displayName: null }, headers)).toMatchObject({
      status: 409,
      body: { error: 'moved' },
    })
    expect(await member.browser.post<ApiErrorBody>(`${api}/auth/options`, {}, headers)).toMatchObject({
      status: 409,
      body: { error: 'moved' },
    })
    const wrong = new ChatSocket((await upgrade(member.browser, roomId, { member: ownerId })).webSocket!)
    expect(await wrong.expect('closed')).toEqual({ t: 'closed', reason: 'moved' })
    const right = new ChatSocket((await upgrade(member.browser, roomId, { member: member.userId })).webSocket!)
    expect(await right.expect('hello')).toMatchObject({ userId: member.userId })
    right.close()
  })

  it('does not open a room that is being deleted', async () => {
    const { owner, roomId, api } = await room()
    await runInDurableObject(exports.Room.getByName(roomId), (_, state) => {
      state.storage.sql.exec('UPDATE room SET closed_at = 1')
    })
    expect((await owner.get(`${api}/passkeys`)).status).toBe(401)
    expect((await owner.site(roomId)).body).toMatchObject({ session: null })
  })
})

describe('a room that cannot answer', () => {
  it('is reported as unavailable, and the log has the reason but not who asked for what', async () => {
    const { owner, ownerId, api } = await room()
    vi.spyOn(Room.prototype, 'icon').mockRejectedValue(new Error('Exceeded allowed rows'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await owner.fetch('GET', `${api}/icons/${ownerId}`)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'unavailable' })
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(log.mock.calls.map(([line]) => line as string)).toEqual(['GET /api/room/icons/:userId failed: Error: Exceeded allowed rows'])
  })

  it('says that a message was not stored, and takes it when it is sent again', async () => {
    const { owner, roomId } = await room()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const socket = await connect(owner, roomId)
    await socket.expect('hello')
    await runInDurableObject(exports.Room.getByName(roomId), (_, state) => {
      vi.spyOn(state.storage, 'transactionSync').mockImplementationOnce(() => {
        throw new Error('Exceeded allowed rows')
      })
    })
    const frame = {
      t: 'send',
      id: messageId(),
      body: sealedBody(),
    }
    socket.send(frame)
    expect(await socket.expect('rejected')).toEqual({ t: 'rejected', id: frame.id, reason: 'unavailable' })
    expect(log.mock.calls.map(([line]) => line as string)).toEqual(['A frame could not be handled: Error: Exceeded allowed rows'])
    socket.send(frame)
    expect((await socket.expect('message')).message.id).toBe(frame.id)
    socket.close()
  })
})

describe('one member', () => {
  function clock(now: number) {
    vi.useFakeTimers({
      now,
      toFake: ['Date'],
    })
  }

  it('can only do so much at once, and goes on after a while', async () => {
    const start = Date.now()
    clock(start)
    const { owner, member, roomId, api } = await room()
    const socket = await connect(member.browser, roomId)
    await socket.expect('hello')
    for (let i = 0; i < 197; i++)
      socket.send({ t: 'history', before: 1 })
    for (let i = 0; i < 197; i++)
      await socket.expect('history')
    socket.send({ t: 'read', seq: 1 })
    const id = messageId()
    socket.send({
      t: 'send',
      id,
      body: sealedBody(),
    })
    expect(await socket.closed).toBe(1013)

    expect(await member.browser.post<ApiErrorBody>(`${api}/profile`, { displayName: null })).toMatchObject({
      status: 429,
      body: { error: 'slow_down' },
    })
    expect((await sendImage(member.browser, roomId, newImage())).status).toBe(429)
    expect((await upgrade(member.browser, roomId)).status).toBe(429)
    expect((await member.browser.get(`${api}/images`)).status).toBe(200)
    expect((await owner.post(`${api}/profile`, { displayName: null })).status).toBe(200)

    clock(start + 10_000)
    const again = await connect(member.browser, roomId)
    await again.expect('hello')
    again.send({
      t: 'send',
      id,
      body: sealedBody(),
    })
    expect((await again.expect('message')).message.id).toBe(id)
    again.close()
  })

  it('can still write after reading a lot', async () => {
    clock(Date.now())
    const { owner, roomId } = await room()
    const phone = await connect(owner, roomId)
    const tablet = await connect(owner, roomId)
    await phone.expect('hello')
    await tablet.expect('hello')
    for (let i = 0; i < 200; i++)
      phone.send({ t: 'read', seq: 1 })
    expect(await tablet.expect('read')).toEqual({ t: 'read', seq: 1 })
    for (let i = 0; i < 180; i++) {
      phone.send({ t: 'history', before: 1 })
      await phone.expect('history')
    }
    phone.send({
      t: 'send',
      id: messageId(),
      body: sealedBody(),
    })
    const { message } = await phone.expect('message')
    expect((await tablet.expect('message')).message).toEqual(message)
    tablet.close()

    for (let i = 0; i < 20; i++)
      phone.send({ t: 'read', seq: 1 })
    expect(await phone.closed).toBe(1013)
  })

  it('pays by the size of what everybody receives', async () => {
    clock(Date.now())
    const { member, roomId } = await room()
    const talk = await connect(member.browser, roomId)
    await talk.expect('hello')
    const ids = Array.from({ length: 11 }, () => messageId())
    for (const id of ids) {
      talk.send({
        t: 'send',
        id,
        body: 'x'.repeat(89_000),
      })
    }
    for (const id of ids.slice(0, 10))
      expect((await talk.expect('message')).message.id).toBe(id)
    expect(await talk.closed).toBe(1013)

    clock(Date.now() + 300_000)
    const react = await connect(member.browser, roomId)
    await react.expect('hello')
    for (let i = 0; i < 12; i++)
      react.send({ t: 'react', id: ids[0], body: `${'r'.repeat(123)}${i % 2}` })
    for (let i = 0; i < 11; i++)
      await react.expect('message')
    expect(await react.closed).toBe(1013)
  })

  it('pays for what makes no sense as well', async () => {
    clock(Date.now())
    const { member, roomId } = await room()
    for (const junk of [
      'not JSON',
      '"text"',
      '{"t":"unknown"}',
      '{"t":"history"}',
    ]) {
      const socket = await connect(member.browser, roomId)
      await socket.expect('hello')
      for (let i = 0; i < 200; i++)
        socket.send(junk)
      expect(await socket.closed, junk).toBe(1013)
      clock(Date.now() + 300_000)
    }
  })
})
