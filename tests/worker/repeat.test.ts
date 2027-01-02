import type { AddPasskeyOptionsResponse, ApiErrorBody, AuthFinishResponse, AuthOptionsResponse, CreateRoomResponse, InviteFinishResponse, PasskeysResponse, SetupFinishResponse, SetupOptionsResponse } from '../../src/shared/api.ts'
import type { Reply } from './support/client.ts'
import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomToken } from '../../src/shared/base64url.ts'
import { REPEAT_LIFETIME } from '../../src/worker/room/index.ts'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import { addMember, admin, adminState, BASE_ORIGIN, Browser, connect, createRoom, invite, issueCode, openInvite, openRoom, roomOrigin, SEALED_NAME, setPassphrase, WRAPPED_KEY } from './support/client.ts'

const OTHER_KEY = {
  keyVersion: 1,
  data: 'x'.repeat(80),
}

afterEach(() => {
  vi.useRealTimers()
})

function counts(roomId: string) {
  return runInDurableObject(exports.Room.getByName(roomId), (_, { storage: { sql } }) => {
    const count = (query: string) => sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${query}`).one().n
    return {
      users: count('users'),
      passkeys: count('passkeys'),
      passes: count('passes'),
      messages: count('messages'),
    }
  })
}

function later() {
  vi.useFakeTimers({
    now: Date.now() + REPEAT_LIFETIME + 1,
    toFake: ['Date'],
  })
}

function passIn(reply: Reply<unknown>): string | undefined {
  return /__Host-pass=([\w-]+)/.exec(reply.setCookie.join())?.[1]
}

async function roomToSetUp() {
  const { roomId, setupToken } = await createRoom(new Browser())
  const origin = roomOrigin(roomId)
  const options = await new Browser().post<SetupOptionsResponse>(`${origin}/api/room/setup/options`, { setupToken })
  const body = {
    setupToken,
    credential: await new SoftAuthenticator().create(origin, options.body.options),
    wrappedKey: WRAPPED_KEY,
    name: SEALED_NAME,
  }
  return {
    roomId,
    body,
    finish: (sent: object = body) => new Browser().post<SetupFinishResponse & ApiErrorBody>(`${origin}/api/room/setup/finish`, sent),
  }
}

async function roomWithInvitation() {
  const owner = new Browser()
  const { roomId } = await openRoom(owner, new SoftAuthenticator())
  await setPassphrase(owner, roomId)
  const origin = roomOrigin(roomId)
  const { inviteId, verifier, userId } = await invite(owner, roomId)
  const opened = await openInvite(new Browser(), roomId, { inviteId, verifier })
  const body = {
    inviteId,
    verifier,
    credential: await new SoftAuthenticator().create(origin, opened.body.options),
    wrappedKey: WRAPPED_KEY,
  }
  return {
    owner,
    roomId,
    userId,
    body,
    finish: (sent: object = body) => new Browser().post<InviteFinishResponse & ApiErrorBody>(`${origin}/api/room/invite/finish`, sent),
  }
}

describe('a request that arrives again, because its answer was lost,', () => {
  it('creates one room, and uses its code once', async () => {
    const code = await issueCode(1)
    const body = {
      name: 'Lunch',
      location: 'apac',
      setupToken: randomToken(),
      code,
    }
    const create = (change: object = {}) => new Browser().post<CreateRoomResponse & ApiErrorBody>(`${BASE_ORIGIN}/api/rooms`, {
      ...body,
      ...change,
    })
    const first = await create()
    expect(first.status).toBe(201)
    expect(await create()).toMatchObject({ status: 201, body: first.body })
    expect(await create({ name: 'Dinner' })).toMatchObject({ status: 201, body: first.body })
    expect((await create({
      setupToken: randomToken(),
    })).body).toEqual({ error: 'code_invalid' })
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM rooms').first('n')).toBe(1)

    const origin = roomOrigin(first.body.roomId)
    const options = await new Browser().post<SetupOptionsResponse>(`${origin}/api/room/setup/options`, { setupToken: body.setupToken })
    expect(options.body.roomName).toBe('Dinner')
  })

  it('sets up the room once, and lets the creator in', async () => {
    const { roomId, body, finish } = await roomToSetUp()
    const first = await finish()
    const again = await finish()
    expect(again).toMatchObject({ status: 200, body: first.body })
    expect(passIn(first)).toMatch(/^[\w-]{43}$/)
    expect(passIn(again)).toBe(passIn(first))
    expect(await counts(roomId)).toEqual({
      users: 1,
      passkeys: 1,
      passes: 1,
      messages: 0,
    })
    for (const other of [
      { wrappedKey: OTHER_KEY },
      {
        setupToken: randomToken(),
      },
    ]) {
      expect((await finish({
        ...body,
        ...other,
      })).body).toEqual({ error: 'setup_unavailable' })
    }
    later()
    expect((await finish()).body).toEqual({ error: 'setup_unavailable' })
  })

  it('lets the invited person join once, also when both arrive together', async () => {
    const { roomId, userId, body, finish } = await roomWithInvitation()
    const answers = await Promise.all([
      finish(),
      finish(),
    ])
    answers.push(await finish())
    for (const answer of answers) {
      expect(answer).toMatchObject({
        status: 200,
        body: {
          session: { userId, admin: false },
        },
      })
    }
    expect(new Set(answers.map(passIn)).size).toBe(1)
    expect(await counts(roomId)).toEqual({
      users: 2,
      passkeys: 2,
      passes: 2,
      messages: 1,
    })
    for (const other of [
      { wrappedKey: OTHER_KEY },
      {
        verifier: randomToken(),
      },
      {
        inviteId: randomToken(),
        verifier: randomToken(),
      },
    ]) {
      expect((await finish({
        ...body,
        ...other,
      })).body).toEqual({ error: 'invite_unavailable' })
    }
    later()
    expect((await finish()).body).toEqual({ error: 'invite_unavailable' })
  })

  it('confirms a passkey once, and keeps the browser signed in', async () => {
    const browser = new Browser()
    const authenticator = new SoftAuthenticator({ synced: false, attachment: 'cross-platform', counts: true })
    const { roomId } = await openRoom(browser, authenticator)
    const origin = roomOrigin(roomId)
    const options = await browser.post<AuthOptionsResponse>(`${origin}/api/room/auth/options`)
    const credential = await authenticator.get(origin, options.body.options)
    const headers = { Cookie: `__Host-pass=${browser.pass(roomId)}` }
    const finish = () => new Browser().post<AuthFinishResponse & ApiErrorBody>(`${origin}/api/room/auth/finish`, { credential }, headers)
    const together = await Promise.all([
      finish(),
      finish(),
    ])
    const last = await finish()
    for (const answer of together)
      expect(answer).toMatchObject({ status: 200, body: last.body })
    expect(last.body.wrappedKey).toEqual(WRAPPED_KEY)
    expect(new Set([...together, last].map(passIn)).size).toBe(1)
    expect(await counts(roomId)).toMatchObject({ passes: 1 })
    const counter = await runInDurableObject(exports.Room.getByName(roomId), (_, state) =>
      state.storage.sql.exec<{ counter: number }>('SELECT counter FROM passkeys').one().counter)
    expect(counter).toBe(2)
    const again = await new Browser().request<{ session: object | null }>('GET', `${origin}/api/site`, undefined, { Cookie: `__Host-pass=${passIn(last)}` })
    expect(again.body.session).not.toBeNull()
  })

  it('adds the passkey once, also when it was the last that fits', async () => {
    const browser = new Browser()
    const { roomId } = await openRoom(browser, new SoftAuthenticator())
    const origin = roomOrigin(roomId)
    const finish = (sent: object) => browser.post<PasskeysResponse & ApiErrorBody>(`${origin}/api/room/passkeys/finish`, sent)
    let body: object = {}
    for (let count = 2; count <= 5; count++) {
      const options = await browser.post<AddPasskeyOptionsResponse>(`${origin}/api/room/passkeys/options`)
      body = {
        credential: await new SoftAuthenticator().create(origin, options.body.options),
        wrappedKey: WRAPPED_KEY,
      }
      expect((await finish(body)).body).toMatchObject({ count })
    }
    expect(await finish(body)).toMatchObject({
      status: 200,
      body: { count: 5 },
    })
    expect(await counts(roomId)).toMatchObject({ passkeys: 5, passes: 1 })
    expect((await finish({ ...body, wrappedKey: OTHER_KEY })).body).toEqual({ error: 'passkey_limit' })
  })

  it('suspends a member once', async () => {
    const owner = new Browser()
    const { roomId } = await openRoom(owner, new SoftAuthenticator())
    await setPassphrase(owner, roomId)
    const { userId } = await addMember(owner, roomId)
    for (let i = 0; i < 2; i++)
      expect((await admin(owner, roomId, 'members/suspend', { userId })).status).toBe(200)
    expect(await counts(roomId)).toMatchObject({ messages: 2 })
  })

  it('brings nobody back who was suspended or signed out meanwhile', async () => {
    const suspended = await roomWithInvitation()
    expect((await suspended.finish()).status).toBe(200)
    expect((await admin(suspended.owner, suspended.roomId, 'members/suspend', { userId: suspended.userId })).status).toBe(200)
    expect((await suspended.finish()).body).toEqual({ error: 'invite_unavailable' })

    const ended = await roomWithInvitation()
    expect((await ended.finish()).status).toBe(200)
    const member = (await adminState(ended.owner, ended.roomId)).body.members[1]!
    expect((await admin(ended.owner, ended.roomId, 'passes/revoke', { userId: ended.userId, passId: member.passes[0]!.id })).status).toBe(200)
    expect((await ended.finish()).body).toEqual({ error: 'invite_unavailable' })
    expect(await counts(ended.roomId)).toMatchObject({ passes: 1 })
  })

  it('does not disturb whoever is in the room by then', async () => {
    const { roomId, body, finish } = await roomWithInvitation()
    const guest = new Browser()
    expect((await guest.post(`${roomOrigin(roomId)}/api/room/invite/finish`, body)).status).toBe(200)
    const socket = await connect(guest, roomId)
    await socket.expect('hello')
    expect((await finish()).status).toBe(200)
    socket.send({ t: 'history', before: 1 })
    await socket.expect('history')
    expect((await guest.site(roomId)).body).toMatchObject({
      session: {
        userId: expect.any(String) as string,
      },
    })
    socket.close()
  })
})
