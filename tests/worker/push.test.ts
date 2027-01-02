import type { ApiErrorBody } from '../../src/shared/api.ts'
import type { PushKeyResponse, PushMessage } from '../../src/shared/push.ts'
import type { SoftSubscription } from '../support/push/core.ts'
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PUSH_BATCH, PUSH_RETRY_DELAYS, PUSH_TOKEN_REUSE } from '../../src/worker/room/push.ts'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import { SoftPushService } from '../support/push/core.ts'
import {
  addMember,
  admin,
  adminState,
  Browser,
  connect,
  enter,
  invite,
  join,
  messageId,
  newImage,
  openRoom,
  roomOrigin,
  SEALED_NAME,
  sealedBody,
  sendImage,
  setPassphrase,
} from './support/client.ts'

const PREVIEW = 'v'.repeat(574)
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function insertDevices(sql: SqlStorage, userId: string, origin: string, subscriptions: SoftSubscription[]): void {
  for (const [index, { endpoint, p256dh, auth }] of subscriptions.entries()) {
    const { id } = sql.exec<{ id: number }>(
      'INSERT INTO passes (token_hash, user_id, device, created_at, last_used_at) VALUES (?, ?, ?, ?, ?) RETURNING id',
      `hash ${index}`,
      userId,
      'ios/safari',
      Date.now(),
      Date.now(),
    ).one()
    sql.exec(
      'INSERT INTO push_subscriptions (pass_id, endpoint, p256dh, auth, origin, fallback, notified_seq) VALUES (?, ?, ?, ?, ?, ?, 0)',
      id,
      endpoint,
      p256dh,
      auth,
      origin,
      'New message',
    )
  }
}

async function room(name = 'Lunch') {
  const service = new SoftPushService()
  const requests = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => service.handle(new Request(input as string, init as RequestInit)))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const owner = new Browser()
  const authenticator = new SoftAuthenticator()
  const { roomId } = await openRoom(owner, authenticator, name)
  expect((await setPassphrase(owner, roomId)).status).toBe(200)
  const ownerId = (await adminState(owner, roomId)).body.userId
  const member = await addMember(owner, roomId)
  const origin = roomOrigin(roomId)
  const stub = exports.Room.getByName(roomId)
  const inRoom = <T>(action: (sql: SqlStorage) => T) =>
    runInDurableObject(stub, (_, state) => action(state.storage.sql))
  const publicKey = async (browser = owner) => (await browser.get<PushKeyResponse>(`${origin}/api/room/push`)).body.publicKey
  const save = (browser: Browser, subscription: unknown, fallback = 'New message') =>
    browser.post<ApiErrorBody>(`${origin}/api/room/push`, { ...subscription as object, fallback })
  return {
    service,
    requests,
    owner,
    ownerId,
    authenticator,
    member,
    roomId,
    origin,
    inRoom,
    save,
    alarm: async () => {
      const at = await runInDurableObject(stub, (_, state) => state.storage.getAlarm())
      return at !== null && at < Date.now() + HOUR && await runDurableObjectAlarm(stub)
    },
    publicKey,
    subscribe: async (browser: Browser, fallback?: string) => {
      const subscription = await service.subscribe(await publicKey(browser))
      expect((await save(browser, subscription, fallback)).status).toBe(200)
      return subscription
    },
    write: async (browser: Browser, preview: string | null = PREVIEW) => {
      const socket = await connect(browser, roomId)
      await socket.expect('hello')
      const id = messageId()
      socket.send({
        t: 'send',
        id,
        body: sealedBody(),
        ...(preview === null
          ? {}
          : { preview }),
      })
      const { message } = await socket.expect('message')
      socket.close()
      return message
    },
    pushes: (endpoint: string) => service.received(endpoint).map(push => JSON.parse(push.text) as PushMessage),
    waiting: () => inRoom(sql => sql.exec('SELECT COUNT(*) AS n FROM previews').one().n),
  }
}

describe('telling members about a message', () => {
  it('reaches every other member who asked for it, with what their device needs to show it', async () => {
    const { service, owner, ownerId, member, roomId, origin, subscribe, write, pushes, waiting } = await room()
    const phone = await subscribe(owner)
    const own = await subscribe(member.browser)
    const quiet = await addMember(owner, roomId)

    const message = await write(member.browser)
    await vi.waitFor(() => expect(service.received(phone.endpoint)).toHaveLength(1))
    expect(pushes(phone.endpoint)).toEqual([
      {
        web_push: 8030,
        mutable: true,
        app_badge: 3,
        notification: {
          title: 'Lunch',
          body: 'New message',
          navigate: `${origin}/`,
          data: {
            roomId,
            id: message.id,
            kind: 'text',
            sentAt: message.sentAt,
            preview: PREVIEW,
            sender: { userId: member.userId, name: SEALED_NAME, displayName: null },
            unread: 3,
          },
        },
      },
    ])
    expect(service.received(own.endpoint)).toEqual([])
    await vi.waitFor(async () => expect(await waiting()).toBe(0))

    await write(quiet.browser)
    await vi.waitFor(() => expect(service.received(own.endpoint)).toHaveLength(1))
    await vi.waitFor(() => expect(service.received(phone.endpoint)).toHaveLength(2))
    expect(pushes(own.endpoint)[0]!.notification.data.sender!.userId).toBe(quiet.userId)
    await write(owner)
    await vi.waitFor(() => expect(service.received(own.endpoint)).toHaveLength(2))
    expect(pushes(own.endpoint)[1]!.notification.data.sender).toEqual({ userId: ownerId, name: SEALED_NAME, displayName: null })
    expect(service.received(phone.endpoint)).toHaveLength(2)
    expect(service.problems).toEqual([])
  })

  it('says that an image came without saying what is in it, and does without a preview that is not sealed', async () => {
    const { service, owner, member, roomId, subscribe, write, pushes } = await room()
    const { endpoint } = await subscribe(owner)
    const image = newImage()
    expect((await sendImage(member.browser, roomId, image)).status).toBe(200)
    await vi.waitFor(() => expect(service.received(endpoint)).toHaveLength(1))
    expect(pushes(endpoint)[0]!.notification.data).toMatchObject({ id: image.id, kind: 'image', preview: null })

    for (const [index, preview] of ['hello in plain text', null].entries()) {
      await write(member.browser, preview)
      await vi.waitFor(() => expect(service.received(endpoint)).toHaveLength(index + 2))
      expect(pushes(endpoint).at(-1)!.notification.data).toMatchObject({ kind: 'text', preview: null })
    }
  })

  it('keeps no preview when nobody asked to be told', async () => {
    const { owner, member, subscribe, write, waiting, alarm, requests } = await room()
    await write(owner)
    expect(await waiting()).toBe(0)
    expect(await alarm()).toBe(false)
    await subscribe(member.browser)
    await write(member.browser)
    expect(await waiting()).toBe(0)
    expect(await alarm()).toBe(false)
    expect(requests).not.toHaveBeenCalled()
  })

  it('proves who it is to the push service with the same token for hours, also after the room slept', async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
    })
    const { owner, member, roomId, subscribe, write, alarm, requests } = await room()
    await subscribe(owner)
    const tokens = () => requests.mock.calls.map(([, init]) => new Headers((init as RequestInit).headers).get('Authorization'))
    await write(member.browser)
    await alarm()
    await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(1))
    await evictDurableObject(exports.Room.getByName(roomId))
    vi.setSystemTime(Date.now() + PUSH_TOKEN_REUSE - 5 * MINUTE)
    await write(member.browser)
    await alarm()
    expect(requests).toHaveBeenCalledTimes(2)
    vi.setSystemTime(Date.now() + 10 * MINUTE)
    await write(member.browser)
    await alarm()
    expect(requests).toHaveBeenCalledTimes(3)
    const [first, second, third] = tokens()
    expect(second).toBe(first)
    expect(third).not.toBe(first)
  })

  it('does not go back to what was written before the device asked', async () => {
    const { service, owner, member, subscribe, write, pushes } = await room()
    await write(member.browser)
    const { endpoint } = await subscribe(owner)
    const message = await write(member.browser)
    await vi.waitFor(() => expect(service.received(endpoint)).toHaveLength(1))
    expect(pushes(endpoint)[0]!.notification.data).toMatchObject({ id: message.id, unread: 3 })
  })
})

describe('a member who has the room open', () => {
  it('is not told about what they read', async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
    })
    const { owner, member, roomId, subscribe, write, alarm, requests, waiting } = await room()
    await subscribe(owner)
    const open = await connect(owner, roomId)
    await open.expect('hello')
    const { seq } = await write(member.browser)
    await open.expect('message')
    expect(await alarm()).toBe(true)
    expect(requests).not.toHaveBeenCalled()

    const other = await connect(owner, roomId)
    await other.expect('hello')
    open.send({ t: 'read', seq })
    await other.expect('read')
    vi.setSystemTime(Date.now() + 3000)
    expect(await alarm()).toBe(true)
    expect(requests).not.toHaveBeenCalled()
    expect(await waiting()).toBe(0)
    expect(await alarm()).toBe(false)
    open.close()
    other.close()
  })

  it('is told after a moment if they did not, once for everything that came in the meantime', async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
    })
    const { service, owner, member, roomId, subscribe, write, alarm, pushes } = await room()
    const { endpoint } = await subscribe(owner)
    const background = await connect(owner, roomId)
    await background.expect('hello')
    await write(member.browser)
    vi.setSystemTime(Date.now() + 1500)
    const last = await write(member.browser)
    expect(await alarm()).toBe(true)
    expect(service.received(endpoint)).toEqual([])
    vi.setSystemTime(Date.now() + 600)
    expect(await alarm()).toBe(true)
    expect(pushes(endpoint)).toHaveLength(1)
    expect(pushes(endpoint)[0]!.notification.data).toMatchObject({ id: last.id, unread: 3 })
    expect(await alarm()).toBe(false)
    background.close()
  })

  it('is not told about what was taken back before that', async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
    })
    const { service, owner, member, roomId, origin, subscribe, write, alarm, pushes, waiting } = await room()
    const { endpoint } = await subscribe(owner)
    const background = await connect(owner, roomId)
    await background.expect('hello')
    const unsend = (ids: string[]) => member.browser.post(`${origin}/api/room/messages/delete`, { ids })
    const kept = await write(member.browser)
    const mistake = await write(member.browser)
    expect((await unsend([mistake.id])).status).toBe(200)
    expect(await waiting()).toBe(1)
    vi.setSystemTime(Date.now() + 3000)
    await alarm()
    expect(pushes(endpoint).map(push => push.notification.data.id)).toEqual([kept.id])

    const regretted = await write(member.browser)
    expect((await unsend([regretted.id])).status).toBe(200)
    vi.setSystemTime(Date.now() + 3000)
    await alarm()
    expect(service.received(endpoint)).toHaveLength(1)
    background.close()
  })
})

describe('a push service that does not take the message', () => {
  it('means the device is gone, until the browser subscribes anew', async () => {
    const { service, owner, member, subscribe, save, write, requests, pushes } = await room()
    const old = await subscribe(owner)
    service.answer(old.endpoint, { status: 410 })
    await write(member.browser)
    await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(1))
    await vi.waitFor(async () => expect(await save(owner, old)).toMatchObject({
      status: 409,
      body: { error: 'push_expired' },
    }))
    await write(member.browser)
    expect(requests).toHaveBeenCalledTimes(1)

    const renewed = await subscribe(owner)
    const message = await write(member.browser)
    await vi.waitFor(() => expect(service.received(renewed.endpoint)).toHaveLength(1))
    expect(pushes(renewed.endpoint)[0]!.notification.data.id).toBe(message.id)
    expect(requests).toHaveBeenCalledTimes(2)
  })

  it('does not cost the device what it missed, once it has subscribed anew', async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
    })
    const { service, owner, member, subscribe, write, alarm, requests, pushes } = await room()
    const old = await subscribe(owner)
    service.answer(old.endpoint, { status: 410 })
    const missed = await write(member.browser)
    await alarm()
    await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(1))
    const renewed = await subscribe(owner)
    vi.setSystemTime(Date.now() + 3000)
    await alarm()
    expect(pushes(renewed.endpoint).map(push => push.notification.data.id)).toEqual([missed.id])
  })

  it('starts counting anew once the message was read elsewhere', async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
    })
    const { service, owner, member, roomId, subscribe, write, alarm, requests, inRoom } = await room()
    const { endpoint } = await subscribe(owner)
    const state = () => inRoom(sql => sql.exec<{ attempts: number, retry_at: number | null }>('SELECT attempts, retry_at FROM push_subscriptions').one())
    service.answer(endpoint, ...Array.from({ length: PUSH_RETRY_DELAYS.length }, () => ({ status: 503 })))
    const { seq } = await write(member.browser)
    await vi.waitFor(async () => expect((await state()).attempts).toBe(1))
    for (let i = 1; i < PUSH_RETRY_DELAYS.length; i++) {
      vi.setSystemTime((await state()).retry_at!)
      await alarm()
    }
    expect(await state()).toMatchObject({ attempts: PUSH_RETRY_DELAYS.length })

    const laptop = await connect(owner, roomId)
    await laptop.expect('hello')
    laptop.send({ t: 'read', seq })
    const other = await connect(owner, roomId)
    expect((await other.expect('hello')).unread).toBe(0)
    vi.setSystemTime((await state()).retry_at!)
    await alarm()
    expect(requests).toHaveBeenCalledTimes(PUSH_RETRY_DELAYS.length)
    expect(await state()).toEqual({ attempts: 0, retry_at: null })
    laptop.close()
    other.close()
  })

  it('does not keep the devices of the other services waiting when it hangs', async () => {
    const { service, owner, ownerId, member, origin, publicKey, subscribe, write, inRoom, requests } = await room()
    await subscribe(owner)
    const stuck = new SoftPushService('https://web.push.apple.com')
    const last = await service.subscribe(await publicKey())
    const phones = await Promise.all(Array.from({ length: 6 }, () => stuck.subscribe('key')))
    await inRoom(sql => insertDevices(sql, ownerId, origin, [
      ...phones,
      last,
    ]))
    let ended = 0
    requests.mockImplementation(async (input, init) => {
      if (!String(input).startsWith('https://web.push.apple.com'))
        return await service.handle(new Request(input as string, init as RequestInit))
      await new Promise(resolve => setTimeout(resolve, 300))
      ended++
      throw new TypeError('Network connection lost')
    })
    await write(member.browser)
    await vi.waitFor(() => expect(service.received(last.endpoint)).toHaveLength(1))
    expect(ended).toBe(0)
    await vi.waitFor(() => expect(ended).toBe(6))
  })

  it('is tried again with growing pauses, and then left alone until the next message', async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
    })
    const { service, owner, member, subscribe, write, alarm, requests, pushes, inRoom, waiting } = await room()
    const { endpoint } = await subscribe(owner)
    const retryAt = () => inRoom(sql => sql.exec<{ retry_at: number | null }>('SELECT retry_at FROM push_subscriptions').one().retry_at)
    service.answer(endpoint, ...Array.from({ length: PUSH_RETRY_DELAYS.length + 1 }, () => ({ status: 503 })))
    await write(member.browser)
    await vi.waitFor(async () => expect(await retryAt()).not.toBeNull())
    for (const index of PUSH_RETRY_DELAYS.keys()) {
      expect(requests).toHaveBeenCalledTimes(index + 1)
      expect(await waiting()).toBe(1)
      const at = (await retryAt())!
      vi.setSystemTime(at - 1000)
      await alarm()
      expect(requests).toHaveBeenCalledTimes(index + 1)
      vi.setSystemTime(at)
      await alarm()
      const next = PUSH_RETRY_DELAYS[index + 1]
      if (next !== undefined)
        expect(await retryAt()).toBe(at + next)
    }
    expect(requests).toHaveBeenCalledTimes(PUSH_RETRY_DELAYS.length + 1)
    expect(await retryAt()).toBeNull()
    expect(await waiting()).toBe(0)
    expect(await alarm()).toBe(false)

    const message = await write(member.browser)
    expect(await alarm()).toBe(true)
    expect(pushes(endpoint).map(push => push.notification.data.id)).toEqual([message.id])
  })

  it('may ask for a longer pause, after which the newest message is sent', async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
    })
    const { service, owner, member, subscribe, write, alarm, requests, pushes } = await room()
    const { endpoint } = await subscribe(owner)
    service.answer(endpoint, {
      status: 429,
      headers: { 'Retry-After': '300' },
    })
    await write(member.browser)
    await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(1))
    vi.setSystemTime(Date.now() + 4 * MINUTE)
    const newest = await write(member.browser)
    await alarm()
    expect(requests).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 2 * MINUTE)
    await alarm()
    await vi.waitFor(() => expect(service.received(endpoint)).toHaveLength(1))
    expect(pushes(endpoint)[0]!.notification.data.id).toBe(newest.id)
  })

  it('does not hold up the other devices, however many there are', async () => {
    const { service, owner, ownerId, member, origin, publicKey, subscribe, write, inRoom, requests } = await room()
    const first = await subscribe(owner)
    const key = await publicKey()
    const more = await Promise.all(Array.from({ length: PUSH_BATCH + 5 }, () => service.subscribe(key)))
    await inRoom(sql => insertDevices(sql, ownerId, origin, more))
    service.answer(first.endpoint, { status: 500 })
    await write(member.browser)
    await vi.waitFor(() => {
      for (const { endpoint } of more)
        expect(service.received(endpoint)).toHaveLength(1)
    }, { timeout: 5000 })
    expect(requests).toHaveBeenCalledTimes(more.length + 1)
    expect(service.problems).toEqual([])
  })
})

describe('the subscription of a device', () => {
  const count = (sql: SqlStorage) => sql.exec('SELECT COUNT(*) AS n FROM push_subscriptions').one().n

  it('belongs to a member who is in the room, and to a known push service', async () => {
    const { service, owner, origin, save, inRoom } = await room()
    const refused = {
      status: 401,
      body: { error: 'not_entered' },
    }
    const visitor = new Browser()
    expect(await visitor.get(`${origin}/api/room/push`)).toMatchObject(refused)
    const early = await service.subscribe('key')
    expect((await save(owner, early)).status).toBe(400)

    const { publicKey } = (await owner.get<PushKeyResponse>(`${origin}/api/room/push`)).body
    expect(publicKey).toMatch(/^B[\w-]{86}$/)
    expect((await owner.get<PushKeyResponse>(`${origin}/api/room/push`)).body).toEqual({ publicKey })
    const subscription = await service.subscribe(publicKey)
    expect(await save(visitor, subscription)).toMatchObject(refused)
    expect(await visitor.post(`${origin}/api/room/push/remove`)).toMatchObject(refused)
    expect((await owner.post(`${origin}/api/room/push`, { ...subscription, fallback: 'x' }, { Origin: 'http://w3e5r7t9.app.localhost' })).status).toBe(403)

    for (const change of [
      { endpoint: 'https://example.com/push' },
      { endpoint: undefined },
      { p256dh: 'short' },
      { p256dh: `B${'A'.repeat(86)}` },
      { auth: 'short' },
      { fallback: '' },
      {
        fallback: 'x'.repeat(101),
      },
      { fallback: 7 },
    ]) {
      expect(await owner.post(`${origin}/api/room/push`, {
        ...subscription,
        fallback: 'New message',
        ...change,
      }), JSON.stringify(change)).toMatchObject({
        status: 400,
        body: { error: 'bad_request' },
      })
    }
    expect(await inRoom(count)).toBe(0)
    expect((await save(owner, subscription)).status).toBe(200)
    expect((await save(owner, subscription)).status).toBe(200)
    expect(await inRoom(count)).toBe(1)
    expect((await owner.post(`${origin}/api/room/push/remove`)).status).toBe(200)
    expect(await inRoom(count)).toBe(0)
  })

  it('stays when the passkey is used again, and moves along when the browser gets a new pass', async () => {
    const { service, owner, authenticator, member, roomId, subscribe, save, write, inRoom } = await room()
    const subscription = await subscribe(owner)
    expect((await enter(owner, authenticator, roomId)).status).toBe(200)
    expect(await inRoom(count)).toBe(1)
    owner.forget(roomId)
    expect((await enter(owner, authenticator, roomId)).status).toBe(200)
    expect((await save(owner, subscription)).status).toBe(200)
    expect(await inRoom(count)).toBe(1)
    await write(member.browser)
    await vi.waitFor(() => expect(service.received(subscription.endpoint)).toHaveLength(1))
  })

  it('ends with the pass it belongs to', async () => {
    const { owner, member, roomId, origin, subscribe, write, inRoom, requests } = await room()
    const passId = async (browser: Browser) => (await browser.get<{ passes: { id: number, current: boolean }[] }>(`${origin}/api/room/passes`)).body.passes.find(pass => pass.current)!.id

    await subscribe(member.browser)
    expect((await admin(owner, roomId, 'passes/revoke', { userId: member.userId, passId: await passId(member.browser) })).status).toBe(200)
    expect(await inRoom(count)).toBe(0)

    expect((await enter(member.browser, member.authenticator, roomId)).status).toBe(200)
    await subscribe(member.browser)
    const again = await invite(owner, roomId, member.userId)
    expect(await inRoom(count)).toBe(0)

    expect((await join(member.browser, member.authenticator, roomId, again)).status).toBe(200)
    await subscribe(member.browser)
    expect((await admin(owner, roomId, 'members/suspend', { userId: member.userId })).status).toBe(200)
    expect(await inRoom(count)).toBe(0)

    const leaver = await addMember(owner, roomId)
    await subscribe(leaver.browser)
    expect((await leaver.browser.post(`${origin}/api/room/leave`)).status).toBe(200)
    expect(await inRoom(count)).toBe(0)
    await write(owner)
    expect(requests).not.toHaveBeenCalled()
  })
})
