import type { ApiErrorBody, AuthOptionsResponse, SetupOptionsResponse } from '../../src/shared/api.ts'
import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomToken } from '../../src/shared/base64url.ts'
import { decodeUserHandle } from '../../src/shared/handle.ts'
import { isValidRoomId } from '../../src/shared/subdomain.ts'
import { REPEAT_LIFETIME } from '../../src/worker/room/index.ts'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import { BASE_ORIGIN, Browser, createRoom, enter, NO_LINKS, openRoom, roomOrigin, SEALED_NAME, setUp, WRAPPED_KEY } from './support/client.ts'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

function startClock(): number {
  const now = Date.UTC(2027, 0, 1)
  vi.useFakeTimers({
    now,
    toFake: ['Date'],
  })
  return now
}

afterEach(() => {
  vi.useRealTimers()
})

describe('creating a room', () => {
  it('registers the room and hands out a setup token', async () => {
    const browser = new Browser()
    const room = await createRoom(browser, '  Family\u3000chat ')
    expect(isValidRoomId(room.roomId)).toBe(true)
    expect(room.setupToken).toMatch(/^[\w-]{43}$/)
    expect(await env.DB.prepare('SELECT id FROM rooms WHERE id = ?').bind(room.roomId).first()).toEqual({ id: room.roomId })

    const site = await browser.site(room.roomId)
    expect(site.status).toBe(200)
    expect(site.body).toEqual({
      kind: 'room',
      roomId: room.roomId,
      session: null,
      legal: NO_LINKS,
    })

    const options = await browser.post<SetupOptionsResponse>(`${roomOrigin(room.roomId)}/api/room/setup/options`, { setupToken: room.setupToken })
    expect(options.body.roomName).toBe('Family chat')
  })

  it('refuses names that are empty, too long or contain control characters', async () => {
    const browser = new Browser()
    for (const name of [
      '',
      '   ',
      'x'.repeat(41),
      'a\u0000b',
      'a\u202Eb',
      7,
      undefined,
    ]) {
      const reply = await browser.post<ApiErrorBody>(`${BASE_ORIGIN}/api/rooms`, {
        name,
        location: 'apac',
        setupToken: randomToken(),
      })
      expect(reply.status, String(name)).toBe(400)
      expect(reply.body).toEqual({ error: 'bad_request' })
    }
    expect((await browser.post(`${BASE_ORIGIN}/api/rooms`, {
      name: '家'.repeat(40),
      location: 'apac',
      setupToken: randomToken(),
    })).status).toBe(201)
    for (const setupToken of [undefined, 'short', `${randomToken()}x`])
      expect((await browser.post(`${BASE_ORIGIN}/api/rooms`, { name: 'Lunch', location: 'apac', setupToken })).status).toBe(400)
    await createRoom(browser, '👨‍👩‍👧 family')
  })

  it('records the chosen region and refuses an unknown one', async () => {
    const browser = new Browser()
    const room = await createRoom(browser, 'Far away', 'weur')
    expect(await env.DB.prepare('SELECT location FROM rooms WHERE id = ?').bind(room.roomId).first()).toEqual({ location: 'weur' })
    for (const location of [
      undefined,
      '',
      'mars',
      'APAC',
      7,
    ]) {
      const reply = await browser.post<ApiErrorBody>(`${BASE_ORIGIN}/api/rooms`, {
        name: 'Nowhere',
        location,
        setupToken: randomToken(),
      })
      expect(reply.status, String(location)).toBe(400)
      expect(reply.body).toEqual({ error: 'bad_request' })
    }
  })

  it('is offered only on the base domain', async () => {
    const browser = new Browser()
    const room = await createRoom(browser)
    const reply = await browser.post<ApiErrorBody>(`${roomOrigin(room.roomId)}/api/rooms`, {
      name: 'Nested',
      location: 'apac',
      setupToken: randomToken(),
    })
    expect(reply.status).toBe(404)
  })

  it('does not treat an unknown subdomain as a room', async () => {
    const browser = new Browser()
    const site = await browser.site('k7m2p9xq')
    expect(site.status).toBe(404)
    expect(site.body).toEqual({ kind: 'none' })
    const options = await browser.post<ApiErrorBody>(`${roomOrigin('k7m2p9xq')}/api/room/auth/options`)
    expect(options.status).toBe(404)
    expect(options.body).toEqual({ error: 'room_not_found' })
  })
})

describe('request checks', () => {
  it('refuses state-changing requests from another origin', async () => {
    const browser = new Browser()
    const room = await createRoom(browser)
    const url = `${roomOrigin(room.roomId)}/api/room/auth/options`
    for (const origin of [
      BASE_ORIGIN,
      roomOrigin('w3e5r7t9'),
      'https://example.com',
      'null',
    ]) {
      const reply = await browser.post<ApiErrorBody>(url, {}, { Origin: origin })
      expect(reply.status, origin).toBe(403)
      expect(reply.body).toEqual({ error: 'bad_origin' })
    }
    const missing = await exports.default.fetch(url, { method: 'POST', body: '{}' })
    expect(missing.status).toBe(403)
    expect(missing.headers.get('Cache-Control')).toBe('no-store')
  })

  it('refuses oversized and malformed bodies', async () => {
    const browser = new Browser()
    const room = await createRoom(browser)
    const origin = roomOrigin(room.roomId)
    const large = await browser.post<ApiErrorBody>(`${origin}/api/room/auth/finish`, {
      credential: 'x'.repeat(40_000),
    })
    expect(large.status).toBe(413)
    expect(large.body).toEqual({ error: 'too_large' })
    for (const body of [
      'not json',
      '[]',
      '{"credential":{"id":"a"}}',
      '{"credential":{"id":"a b","type":"public-key","response":{}}}',
    ]) {
      const reply = await browser.post<ApiErrorBody>(`${origin}/api/room/auth/finish`, body)
      expect(reply.status, body).toBe(400)
      expect(reply.body).toEqual({ error: 'bad_request' })
    }
  })
})

describe('setting up a room', () => {
  it('registers the creator as an admin and issues an entry pass', async () => {
    const browser = new Browser()
    const authenticator = new SoftAuthenticator()
    const room = await createRoom(browser, 'Climbing club')
    const origin = roomOrigin(room.roomId)

    const options = await browser.post<SetupOptionsResponse>(`${origin}/api/room/setup/options`, { setupToken: room.setupToken })
    expect(options.status).toBe(200)
    expect(options.body.options).toMatchObject({
      rp: { id: 'app.localhost' },
      user: { name: 'Climbing club', displayName: 'Climbing club' },
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      excludeCredentials: [],
    })
    expect(decodeUserHandle(options.body.options.user.id)).toEqual({ roomId: room.roomId, userId: options.body.userId })

    const credential = await authenticator.create(origin, options.body.options)
    const finished = await browser.post(`${origin}/api/room/setup/finish`, {
      setupToken: room.setupToken,
      credential,
      wrappedKey: WRAPPED_KEY,
      name: SEALED_NAME,
    })
    expect(finished.status).toBe(200)
    const session = { userId: options.body.userId, admin: true, roomName: 'Climbing club' }
    expect(finished.body).toEqual({ session })
    expect(finished.setCookie).toHaveLength(1)
    expect(finished.setCookie[0]).toMatch(/^__Host-pass=[\w-]{43}; Max-Age=34560000; Path=\/; HttpOnly; Secure; SameSite=Strict$/)

    expect((await browser.site(room.roomId)).body).toEqual({
      kind: 'room',
      roomId: room.roomId,
      session,
      legal: NO_LINKS,
    })
  })

  it('stores only a hash of the entry pass', async () => {
    const browser = new Browser()
    const room = await openRoom(browser, new SoftAuthenticator())
    const token = browser.pass(room.roomId)!
    await runInDurableObject(exports.Room.getByName(room.roomId), (_, state) => {
      const rows = state.storage.sql.exec('SELECT token_hash, device FROM passes').toArray()
      expect(rows).toHaveLength(1)
      expect(rows[0]!.token_hash).not.toBe(token)
      expect(rows[0]!.device).toBe('ios/safari')
      const dump = JSON.stringify([
        ...state.storage.sql.exec('SELECT * FROM room').toArray(),
        ...rows,
      ])
      expect(dump).not.toContain(token)
      expect(dump).not.toContain(room.setupToken)
    })
  })

  it('refuses a wrong setup token', async () => {
    const browser = new Browser()
    const room = await createRoom(browser)
    const origin = roomOrigin(room.roomId)
    for (const setupToken of [
      'x'.repeat(43),
      '',
      undefined,
      room.setupToken.slice(1),
    ]) {
      const reply = await browser.post<ApiErrorBody>(`${origin}/api/room/setup/options`, { setupToken })
      expect(reply.status).toBe(403)
      expect(reply.body).toEqual({ error: 'setup_unavailable' })
    }
  })

  it('does not accept the setup token of another room', async () => {
    const browser = new Browser()
    const first = await createRoom(browser)
    const second = await createRoom(browser)
    const reply = await browser.post<ApiErrorBody>(`${roomOrigin(second.roomId)}/api/room/setup/options`, { setupToken: first.setupToken })
    expect(reply.status).toBe(403)
  })

  it('uses the setup token only once', async () => {
    const browser = new Browser()
    const room = await createRoom(browser)
    const origin = roomOrigin(room.roomId)
    const spare = await browser.post<SetupOptionsResponse>(`${origin}/api/room/setup/options`, { setupToken: room.setupToken })
    expect((await setUp(browser, new SoftAuthenticator(), room)).status).toBe(200)

    const options = await browser.post<ApiErrorBody>(`${origin}/api/room/setup/options`, { setupToken: room.setupToken })
    expect(options.status).toBe(403)
    const intruder = new Browser()
    const credential = await new SoftAuthenticator().create(origin, spare.body.options)
    const finish = await intruder.post<ApiErrorBody>(`${origin}/api/room/setup/finish`, {
      setupToken: room.setupToken,
      credential,
      wrappedKey: WRAPPED_KEY,
      name: SEALED_NAME,
    })
    expect(finish.status).toBe(403)
    expect(finish.body).toEqual({ error: 'setup_unavailable' })
    expect(intruder.pass(room.roomId)).toBeUndefined()
  })

  it('lets the creator retry with the same user after a failed attempt', async () => {
    const browser = new Browser()
    const authenticator = new SoftAuthenticator()
    const room = await createRoom(browser)
    const origin = roomOrigin(room.roomId)
    const first = await browser.post<SetupOptionsResponse>(`${origin}/api/room/setup/options`, { setupToken: room.setupToken })
    await authenticator.create(origin, first.body.options)
    const second = await browser.post<SetupOptionsResponse>(`${origin}/api/room/setup/options`, { setupToken: room.setupToken })
    expect(second.body.options.user.id).toBe(first.body.options.user.id)
    expect(second.body.options.challenge).not.toBe(first.body.options.challenge)
    const credential = await authenticator.create(origin, second.body.options)
    expect(authenticator.credentials()).toHaveLength(1)
    const finished = await browser.post(`${origin}/api/room/setup/finish`, {
      setupToken: room.setupToken,
      credential,
      wrappedKey: WRAPPED_KEY,
      name: SEALED_NAME,
    })
    expect(finished.status).toBe(200)
  })

  it('expires the setup token after a day', async () => {
    const start = startClock()
    const browser = new Browser()
    const room = await createRoom(browser)
    const url = `${roomOrigin(room.roomId)}/api/room/setup/options`
    vi.setSystemTime(start + DAY - MINUTE)
    expect((await browser.post(url, { setupToken: room.setupToken })).status).toBe(200)
    vi.setSystemTime(start + DAY)
    expect((await browser.post(url, { setupToken: room.setupToken })).status).toBe(403)
  })

  it('refuses a passkey made on another origin', async () => {
    const browser = new Browser()
    const room = await createRoom(browser)
    const origin = roomOrigin(room.roomId)
    const options = await browser.post<SetupOptionsResponse>(`${origin}/api/room/setup/options`, { setupToken: room.setupToken })
    const credential = await new SoftAuthenticator().create(roomOrigin('w3e5r7t9'), options.body.options)
    const reply = await browser.post<ApiErrorBody>(`${origin}/api/room/setup/finish`, {
      setupToken: room.setupToken,
      credential,
      wrappedKey: WRAPPED_KEY,
      name: SEALED_NAME,
    })
    expect(reply.status).toBe(400)
    expect(reply.body).toEqual({ error: 'verification_failed' })
    expect((await browser.site(room.roomId)).body).toMatchObject({ session: null })
  })

  it('accepts a challenge once and only while it is fresh', async () => {
    const start = startClock()
    const browser = new Browser()
    const authenticator = new SoftAuthenticator()
    const room = await createRoom(browser)
    const origin = roomOrigin(room.roomId)
    const finish = async (credential: unknown) => await browser.post<ApiErrorBody>(`${origin}/api/room/setup/finish`, {
      setupToken: room.setupToken,
      credential,
      wrappedKey: WRAPPED_KEY,
      name: SEALED_NAME,
    })

    const stale = await browser.post<SetupOptionsResponse>(`${origin}/api/room/setup/options`, { setupToken: room.setupToken })
    expect(stale.body.expiresIn).toBe(10 * MINUTE)
    vi.setSystemTime(start + 10 * MINUTE)
    const late = await finish(await authenticator.create(origin, stale.body.options))
    expect(late.status).toBe(400)
    expect(late.body).toEqual({ error: 'challenge_expired' })

    const forged = await finish(await authenticator.create(origin, { ...stale.body.options, challenge: 'bXkgb3duIGNoYWxsZW5nZQ' }))
    expect(forged.body).toEqual({ error: 'challenge_expired' })

    const auth = await browser.post<AuthOptionsResponse>(`${origin}/api/room/auth/options`)
    const crossed = await finish(await authenticator.create(origin, { ...stale.body.options, challenge: auth.body.options.challenge }))
    expect(crossed.body).toEqual({ error: 'challenge_expired' })

    const fresh = await browser.post<SetupOptionsResponse>(`${origin}/api/room/setup/options`, { setupToken: room.setupToken })
    const broken = await authenticator.create(roomOrigin('w3e5r7t9'), fresh.body.options)
    expect((await finish(broken)).body).toEqual({ error: 'verification_failed' })
    const tampered = fresh.body.options.challenge.replace(/.$/, last => last === 'A'
      ? 'B'
      : 'A')
    expect((await finish(await authenticator.create(origin, { ...fresh.body.options, challenge: tampered }))).body).toEqual({ error: 'challenge_expired' })
    expect((await finish(await authenticator.create(origin, fresh.body.options))).status).toBe(200)
  })

  it('does not accept a challenge issued by another room', async () => {
    const browser = new Browser()
    const authenticator = new SoftAuthenticator()
    const first = await createRoom(browser)
    const second = await createRoom(browser)
    const origin = roomOrigin(first.roomId)
    const own = await browser.post<SetupOptionsResponse>(`${origin}/api/room/setup/options`, { setupToken: first.setupToken })
    const foreign = await browser.post<SetupOptionsResponse>(`${roomOrigin(second.roomId)}/api/room/setup/options`, { setupToken: second.setupToken })
    const credential = await authenticator.create(origin, { ...own.body.options, challenge: foreign.body.options.challenge })
    const reply = await browser.post<ApiErrorBody>(`${origin}/api/room/setup/finish`, {
      setupToken: first.setupToken,
      credential,
      wrappedKey: WRAPPED_KEY,
      name: SEALED_NAME,
    })
    expect(reply.body).toEqual({ error: 'challenge_expired' })
  })

  it('refuses a malformed wrapped key or name', async () => {
    const browser = new Browser()
    const room = await createRoom(browser)
    const origin = roomOrigin(room.roomId)
    const options = await browser.post<SetupOptionsResponse>(`${origin}/api/room/setup/options`, { setupToken: room.setupToken })
    const credential = await new SoftAuthenticator().create(origin, options.body.options)
    for (const wrappedKey of [
      undefined,
      { keyVersion: 2, data: WRAPPED_KEY.data },
      { keyVersion: 1, data: 'short' },
      {
        keyVersion: 1,
        data: '+'.repeat(80),
      },
    ]) {
      const reply = await browser.post<ApiErrorBody>(`${origin}/api/room/setup/finish`, {
        setupToken: room.setupToken,
        credential,
        wrappedKey,
        name: SEALED_NAME,
      })
      expect(reply.status).toBe(400)
      expect(reply.body).toEqual({ error: 'bad_request' })
    }
    for (const name of [
      undefined,
      '',
      'Hanako',
      `${SEALED_NAME}s`,
    ]) {
      const reply = await browser.post<ApiErrorBody>(`${origin}/api/room/setup/finish`, {
        setupToken: room.setupToken,
        credential,
        wrappedKey: WRAPPED_KEY,
        name,
      })
      expect(reply.status).toBe(400)
      expect(reply.body).toEqual({ error: 'bad_request' })
    }
  })
})

describe('entering a room', () => {
  it('issues a pass and returns the wrapped key for the passkey that was used', async () => {
    const creator = new Browser()
    const authenticator = new SoftAuthenticator()
    const room = await openRoom(creator, authenticator, 'Book club')
    const session = (await creator.site(room.roomId)).body

    const tablet = new Browser()
    tablet.userAgent = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36'
    expect((await tablet.site(room.roomId)).body).toMatchObject({ session: null })
    const options = await tablet.post<AuthOptionsResponse>(`${roomOrigin(room.roomId)}/api/room/auth/options`)
    expect(options.body.options).toMatchObject({ rpId: 'app.localhost', userVerification: 'required', allowCredentials: [] })
    const credential = await authenticator.get(roomOrigin(room.roomId), options.body.options)
    const entered = await tablet.post(`${roomOrigin(room.roomId)}/api/room/auth/finish`, { credential })
    expect(entered.status).toBe(200)
    expect(entered.body).toEqual({ session: (session as { session: unknown }).session, wrappedKey: WRAPPED_KEY })
    expect(entered.setCookie[0]).toMatch(/^__Host-pass=[\w-]{43}; Max-Age=34560000; Path=\/; HttpOnly; Secure; SameSite=Strict$/)
    expect(tablet.pass(room.roomId)).not.toBe(creator.pass(room.roomId))
    expect((await tablet.site(room.roomId)).body).toEqual(session)
    expect((await creator.site(room.roomId)).body).toEqual(session)

    await runInDurableObject(exports.Room.getByName(room.roomId), (_, state) => {
      const devices = state.storage.sql.exec('SELECT device FROM passes ORDER BY id').toArray().map(row => row.device)
      expect(devices).toEqual(['ios/safari', 'android/chrome'])
    })
  })

  it('offers only the member\'s passkeys when a pass is still held, and replaces that pass', async () => {
    const browser = new Browser()
    const authenticator = new SoftAuthenticator()
    const room = await openRoom(browser, authenticator)
    const before = browser.pass(room.roomId)!
    const [passkey] = authenticator.credentials()

    const options = await browser.post<AuthOptionsResponse>(`${roomOrigin(room.roomId)}/api/room/auth/options`)
    expect(options.body.options.allowCredentials).toEqual([
      {
        type: 'public-key',
        id: passkey!.id,
        transports: ['internal', 'hybrid'],
      },
    ])
    const credential = await authenticator.get(roomOrigin(room.roomId), options.body.options)
    expect((await browser.post(`${roomOrigin(room.roomId)}/api/room/auth/finish`, { credential })).status).toBe(200)
    expect(browser.pass(room.roomId)).not.toBe(before)

    const old = new Browser()
    old.cookies.set(roomOrigin(room.roomId), new Map([
      ['__Host-pass', before],
    ]))
    expect((await old.site(room.roomId)).body).toMatchObject({ session: null })
    await runInDurableObject(exports.Room.getByName(room.roomId), (_, state) => {
      expect(state.storage.sql.exec('SELECT COUNT(*) AS n FROM passes').one().n).toBe(1)
    })
  })

  it('refuses a passkey that belongs to another room', async () => {
    const browser = new Browser()
    const mine = new SoftAuthenticator()
    const theirs = new SoftAuthenticator()
    const room = await openRoom(browser, mine)
    await openRoom(new Browser(), theirs)

    const visitor = new Browser()
    const reply = await enter(visitor, theirs, room.roomId)
    expect(reply.status).toBe(400)
    expect(reply.body).toEqual({ error: 'verification_failed' })
    expect(visitor.pass(room.roomId)).toBeUndefined()
  })

  it('does not accept a pass in another room', async () => {
    const browser = new Browser()
    const first = await openRoom(browser, new SoftAuthenticator())
    const second = await openRoom(new Browser(), new SoftAuthenticator())
    const thief = new Browser()
    thief.cookies.set(roomOrigin(second.roomId), new Map([
      [
        '__Host-pass',
        browser.pass(first.roomId)!,
      ],
    ]))
    expect((await thief.site(second.roomId)).body).toMatchObject({ session: null })
  })

  it('refuses a replayed or tampered assertion', async () => {
    const start = startClock()
    const browser = new Browser()
    const authenticator = new SoftAuthenticator()
    const room = await openRoom(browser, authenticator)
    const origin = roomOrigin(room.roomId)
    const visitor = new Browser()

    const options = await visitor.post<AuthOptionsResponse>(`${origin}/api/room/auth/options`)
    const credential = await authenticator.get(origin, options.body.options)
    expect((await visitor.post(`${origin}/api/room/auth/finish`, { credential })).status).toBe(200)
    const altered = credential.response.signature.replace(/.$/, last => last === 'A'
      ? 'B'
      : 'A')
    const variant = await new Browser().post<ApiErrorBody>(`${origin}/api/room/auth/finish`, {
      credential: {
        ...credential,
        response: { ...credential.response, signature: altered },
      },
    })
    expect(variant.status).toBe(400)
    vi.setSystemTime(start + REPEAT_LIFETIME)
    const replay = await new Browser().post<ApiErrorBody>(`${origin}/api/room/auth/finish`, { credential })
    expect(replay.status).toBe(400)
    expect(replay.body).toEqual({ error: 'challenge_expired' })

    const next = await visitor.post<AuthOptionsResponse>(`${origin}/api/room/auth/options`)
    const elsewhere = await authenticator.get(roomOrigin('w3e5r7t9'), next.body.options)
    const wrongOrigin = await new Browser().post<ApiErrorBody>(`${origin}/api/room/auth/finish`, { credential: elsewhere })
    expect(wrongOrigin.body).toEqual({ error: 'verification_failed' })

    const impostor = new SoftAuthenticator()
    await openRoom(new Browser(), impostor)
    const again = await new Browser().post<AuthOptionsResponse>(`${origin}/api/room/auth/options`)
    const forged = await impostor.get(origin, again.body.options)
    const swapped = await new Browser().post<ApiErrorBody>(`${origin}/api/room/auth/finish`, {
      credential: { ...forged, id: credential.id, rawId: credential.id },
    })
    expect(swapped.status).toBe(400)
    expect(swapped.body).toEqual({ error: 'verification_failed' })
  })

  it('expires an auth challenge after ten minutes', async () => {
    const start = startClock()
    const authenticator = new SoftAuthenticator()
    const room = await openRoom(new Browser(), authenticator)
    const origin = roomOrigin(room.roomId)
    const visitor = new Browser()
    const options = await visitor.post<AuthOptionsResponse>(`${origin}/api/room/auth/options`)
    vi.setSystemTime(start + 10 * MINUTE)
    const credential = await authenticator.get(origin, options.body.options)
    const reply = await visitor.post<ApiErrorBody>(`${origin}/api/room/auth/finish`, { credential })
    expect(reply.body).toEqual({ error: 'challenge_expired' })
  })

  it('stores nothing for a challenge until it is used, and forgets used ones when they expire', async () => {
    const start = startClock()
    const authenticator = new SoftAuthenticator()
    const room = await openRoom(new Browser(), authenticator)
    const origin = roomOrigin(room.roomId)
    const stub = exports.Room.getByName(room.roomId)
    const used = async () => await runInDurableObject(stub, (_, state) => state.storage.sql.exec('SELECT COUNT(*) AS n FROM used_challenges').one().n)
    expect(await used()).toBe(1)

    const visitor = new Browser()
    const early = await visitor.post<AuthOptionsResponse>(`${origin}/api/room/auth/options`)
    for (let i = 0; i < 150; i++)
      await new Browser().post(`${origin}/api/room/auth/options`)
    expect(await used()).toBe(1)

    const credential = await authenticator.get(origin, early.body.options)
    expect((await visitor.post(`${origin}/api/room/auth/finish`, { credential })).status).toBe(200)
    expect(await used()).toBe(2)

    vi.setSystemTime(start + 11 * MINUTE)
    expect((await enter(new Browser(), authenticator, room.roomId)).status).toBe(200)
    expect(await used()).toBe(1)
  })

  it('keeps at most ten passes for a member and drops the least recently used', async () => {
    const start = startClock()
    const authenticator = new SoftAuthenticator()
    const first = new Browser()
    const room = await openRoom(first, authenticator)
    const browsers = [first]
    for (let i = 1; i <= 9; i++) {
      vi.setSystemTime(start + i * MINUTE)
      const browser = new Browser()
      expect((await enter(browser, authenticator, room.roomId)).status).toBe(200)
      browsers.push(browser)
    }
    vi.setSystemTime(start + 2 * HOUR)
    expect((await first.site(room.roomId)).body).toMatchObject({
      session: { admin: true },
    })

    vi.setSystemTime(start + 3 * HOUR)
    const eleventh = new Browser()
    expect((await enter(eleventh, authenticator, room.roomId)).status).toBe(200)

    const alive = await Promise.all([...browsers, eleventh].map(async browser => (await browser.site(room.roomId)).body))
    expect(alive.map(body => body.kind === 'room' && body.session !== null)).toEqual([
      true,
      false,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ])
  })

  it('renews the cookie when a pass is used after an hour, and drops a pass unused for 400 days', async () => {
    const start = startClock()
    const browser = new Browser()
    const room = await openRoom(browser, new SoftAuthenticator())
    const token = browser.pass(room.roomId)!

    vi.setSystemTime(start + HOUR - MINUTE)
    expect((await browser.site(room.roomId)).setCookie).toEqual([])
    vi.setSystemTime(start + HOUR)
    const renewed = await browser.site(room.roomId)
    expect(renewed.setCookie).toHaveLength(1)
    expect(renewed.setCookie[0]).toContain(`__Host-pass=${token}; Max-Age=34560000`)

    vi.setSystemTime(start + HOUR + 400 * DAY - MINUTE)
    expect((await browser.site(room.roomId)).body).toMatchObject({
      session: { admin: true },
    })
    vi.setSystemTime(start + HOUR + 800 * DAY)
    expect((await browser.site(room.roomId)).body).toMatchObject({ session: null })
    await runInDurableObject(exports.Room.getByName(room.roomId), (_, state) => {
      expect(state.storage.sql.exec('SELECT COUNT(*) AS n FROM passes').one().n).toBe(0)
    })
  })
})
