import type { AddPasskeyOptionsResponse, ApiErrorBody, AuthFinishResponse, PasskeysResponse } from '../../src/shared/api.ts'
import { runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeUserHandle } from '../../src/shared/handle.ts'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import { addPasskey, Browser, createRoom, enter, openRoom, roomOrigin, WRAPPED_KEY } from './support/client.ts'

const MINUTE = 60 * 1000

function startClock(): number {
  const now = Date.UTC(2027, 0, 1)
  vi.useFakeTimers({
    now,
    toFake: ['Date'],
  })
  return now
}

function count(browser: Browser, roomId: string) {
  return browser.get<PasskeysResponse & ApiErrorBody>(`${roomOrigin(roomId)}/api/room/passkeys`)
}

function options(browser: Browser, roomId: string) {
  return browser.post<AddPasskeyOptionsResponse & ApiErrorBody>(`${roomOrigin(roomId)}/api/room/passkeys/options`)
}

afterEach(() => {
  vi.useRealTimers()
})

describe('adding a passkey', () => {
  it('registers a second passkey for the same member, with its own wrapped key', async () => {
    const phone = new SoftAuthenticator()
    const laptop = new SoftAuthenticator()
    const browser = new Browser()
    const room = await openRoom(browser, phone)
    const origin = roomOrigin(room.roomId)
    expect((await count(browser, room.roomId)).body).toEqual({ count: 1, limit: 5 })

    const offered = await options(browser, room.roomId)
    expect(offered.status).toBe(200)
    const [first] = phone.credentials()
    expect(offered.body.options).toMatchObject({
      rp: { id: 'app.localhost' },
      user: { name: 'Test room', displayName: 'Test room' },
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    })
    expect(offered.body.options.user.id).toBe(first!.userHandle)
    expect(decodeUserHandle(offered.body.options.user.id)).toEqual({ roomId: room.roomId, userId: offered.body.userId })
    expect(offered.body.options.excludeCredentials.map(descriptor => descriptor.id)).toEqual([first!.id])
    await expect(phone.create(origin, offered.body.options)).rejects.toMatchObject({ name: 'InvalidStateError' })

    const wrappedKey = {
      keyVersion: 1,
      data: 'n'.repeat(80),
    }
    const credential = await laptop.create(origin, offered.body.options)
    const added = await browser.post<PasskeysResponse>(`${origin}/api/room/passkeys/finish`, { credential, wrappedKey })
    expect(added.status).toBe(200)
    expect(added.body).toEqual({ count: 2, limit: 5 })
    expect(added.setCookie).toEqual([])

    const onLaptop = await enter(new Browser(), laptop, room.roomId)
    expect(onLaptop.status).toBe(200)
    expect(onLaptop.body.wrappedKey).toEqual(wrappedKey)
    const onPhone = await enter(new Browser(), phone, room.roomId)
    expect(onPhone.body.wrappedKey).toEqual(WRAPPED_KEY)
    expect(onLaptop.body.session).toEqual(onPhone.body.session)

    const next = await options(browser, room.roomId)
    expect(next.body.options.excludeCredentials.map(descriptor => descriptor.id).sort()).toEqual([first!.id, credential.id].sort())
  })

  it('is refused without an entry pass', async () => {
    const authenticator = new SoftAuthenticator()
    const room = await openRoom(new Browser(), authenticator)
    const origin = roomOrigin(room.roomId)
    const stranger = new Browser()
    for (const reply of [
      await count(stranger, room.roomId),
      await options(stranger, room.roomId),
    ]) {
      expect(reply.status).toBe(401)
      expect(reply.body).toEqual({ error: 'not_entered' })
    }

    const member = new Browser()
    await enter(member, authenticator, room.roomId)
    const offered = await options(member, room.roomId)
    const credential = await new SoftAuthenticator().create(origin, offered.body.options)
    const finished = await stranger.post<ApiErrorBody>(`${origin}/api/room/passkeys/finish`, { credential, wrappedKey: WRAPPED_KEY })
    expect(finished.status).toBe(401)
    expect(finished.body).toEqual({ error: 'not_entered' })
    expect((await count(member, room.roomId)).body.count).toBe(1)
  })

  it('needs an authentication within the last ten minutes', async () => {
    const start = startClock()
    const phone = new SoftAuthenticator()
    const browser = new Browser()
    const room = await openRoom(browser, phone)
    const origin = roomOrigin(room.roomId)

    vi.setSystemTime(start + 10 * MINUTE - 1)
    const offered = await options(browser, room.roomId)
    expect(offered.status).toBe(200)
    const credential = await new SoftAuthenticator().create(origin, offered.body.options)

    vi.setSystemTime(start + 10 * MINUTE)
    const late = await browser.post<ApiErrorBody>(`${origin}/api/room/passkeys/finish`, { credential, wrappedKey: WRAPPED_KEY })
    expect(late.status).toBe(403)
    expect(late.body).toEqual({ error: 'auth_required' })
    const refused = await options(browser, room.roomId)
    expect(refused.status).toBe(403)
    expect(refused.body).toEqual({ error: 'auth_required' })
    expect((await count(browser, room.roomId)).body).toEqual({ count: 1, limit: 5 })

    expect((await enter(browser, phone, room.roomId)).status).toBe(200)
    expect((await addPasskey(browser, new SoftAuthenticator(), room.roomId)).body).toEqual({ count: 2, limit: 5 })
  })

  it('stops at five passkeys', async () => {
    const browser = new Browser()
    const room = await openRoom(browser, new SoftAuthenticator())
    const origin = roomOrigin(room.roomId)
    for (let total = 2; total <= 4; total++)
      expect((await addPasskey(browser, new SoftAuthenticator(), room.roomId)).body).toEqual({ count: total, limit: 5 })

    const offered = await options(browser, room.roomId)
    const fifth = await new SoftAuthenticator().create(origin, offered.body.options)
    const sixth = await new SoftAuthenticator().create(origin, { ...offered.body.options, challenge: (await options(browser, room.roomId)).body.options.challenge })
    expect((await browser.post<PasskeysResponse>(`${origin}/api/room/passkeys/finish`, { credential: fifth, wrappedKey: WRAPPED_KEY })).body).toEqual({ count: 5, limit: 5 })

    const overFinish = await browser.post<ApiErrorBody>(`${origin}/api/room/passkeys/finish`, { credential: sixth, wrappedKey: WRAPPED_KEY })
    expect(overFinish.status).toBe(409)
    expect(overFinish.body).toEqual({ error: 'passkey_limit' })
    const overOptions = await options(browser, room.roomId)
    expect(overOptions.status).toBe(409)
    expect(overOptions.body).toEqual({ error: 'passkey_limit' })
    expect((await count(browser, room.roomId)).body).toEqual({ count: 5, limit: 5 })
  })

  it('accepts a challenge once, and only one issued for adding in this room', async () => {
    const phone = new SoftAuthenticator()
    const browser = new Browser()
    const room = await openRoom(browser, phone)
    const origin = roomOrigin(room.roomId)
    const finish = (credential: unknown) => browser.post<ApiErrorBody>(`${origin}/api/room/passkeys/finish`, { credential, wrappedKey: WRAPPED_KEY })

    const offered = await options(browser, room.roomId)
    const credential = await new SoftAuthenticator().create(origin, offered.body.options)
    expect((await finish(credential)).status).toBe(200)
    const replayed = await finish(await new SoftAuthenticator().create(origin, offered.body.options))
    expect(replayed.status).toBe(400)
    expect(replayed.body).toEqual({ error: 'challenge_expired' })

    const auth = await browser.post<{ options: { challenge: string } }>(`${origin}/api/room/auth/options`)
    const withAuthChallenge = await new SoftAuthenticator().create(origin, { ...offered.body.options, challenge: auth.body.options.challenge })
    expect((await finish(withAuthChallenge)).body).toEqual({ error: 'challenge_expired' })

    const otherBrowser = new Browser()
    const other = await openRoom(otherBrowser, new SoftAuthenticator())
    const foreign = await options(otherBrowser, other.roomId)
    const withForeignChallenge = await new SoftAuthenticator().create(origin, { ...offered.body.options, challenge: foreign.body.options.challenge })
    expect((await finish(withForeignChallenge)).body).toEqual({ error: 'challenge_expired' })

    expect((await count(browser, room.roomId)).body.count).toBe(2)
  })

  it('refuses a passkey made on another origin, a malformed wrapped key and a repeated credential', async () => {
    const browser = new Browser()
    const room = await openRoom(browser, new SoftAuthenticator())
    const origin = roomOrigin(room.roomId)
    const laptop = new SoftAuthenticator()

    const offered = await options(browser, room.roomId)
    const elsewhere = await laptop.create('http://w3e5r7t9.app.localhost', offered.body.options)
    const wrongOrigin = await browser.post<ApiErrorBody>(`${origin}/api/room/passkeys/finish`, { credential: elsewhere, wrappedKey: WRAPPED_KEY })
    expect(wrongOrigin.status).toBe(400)
    expect(wrongOrigin.body).toEqual({ error: 'verification_failed' })

    const fresh = await options(browser, room.roomId)
    const credential = await laptop.create(origin, fresh.body.options)
    for (const wrappedKey of [
      undefined,
      {
        keyVersion: 2,
        data: 'k'.repeat(80),
      },
      {
        keyVersion: 1,
        data: 'k'.repeat(79),
      },
    ]) {
      const reply = await browser.post<ApiErrorBody>(`${origin}/api/room/passkeys/finish`, { credential, wrappedKey })
      expect(reply.status).toBe(400)
      expect(reply.body).toEqual({ error: 'bad_request' })
    }
    expect((await browser.post(`${origin}/api/room/passkeys/finish`, { credential, wrappedKey: WRAPPED_KEY })).status).toBe(200)

    await runInDurableObject(exports.Room.getByName(room.roomId), (_, state) => {
      const rows = state.storage.sql.exec('SELECT user_id, wrapped_key, key_version FROM passkeys ORDER BY created_at, id').toArray()
      expect(rows).toHaveLength(2)
      expect(new Set(rows.map(row => row.user_id)).size).toBe(1)
      expect(state.storage.sql.exec('SELECT COUNT(*) AS n FROM users').one().n).toBe(1)
    })
  })

  it('does not exist before the room is set up', async () => {
    const browser = new Browser()
    const room = await createRoom(browser)
    expect((await count(browser, room.roomId)).status).toBe(401)
    expect((await options(browser, room.roomId)).status).toBe(401)
    const unknown = await options(browser, 'k7m2p9xq')
    expect(unknown.status).toBe(404)
    expect(unknown.body).toEqual({ error: 'room_not_found' })
  })

  it('keeps the entry pass that asked for it', async () => {
    const browser = new Browser()
    const phone = new SoftAuthenticator()
    const room = await openRoom(browser, phone)
    const token = browser.pass(room.roomId)
    expect((await addPasskey(browser, new SoftAuthenticator(), room.roomId)).status).toBe(200)
    expect(browser.pass(room.roomId)).toBe(token)
    const site = await browser.site(room.roomId)
    expect(site.body).toMatchObject({
      session: { admin: true },
    })
    const again = await enter(browser, phone, room.roomId) as { body: AuthFinishResponse }
    expect(again.body.session.admin).toBe(true)
  })
})
