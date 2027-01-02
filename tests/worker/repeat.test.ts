import type { AddPasskeyOptionsResponse, ApiErrorBody, InviteFinishResponse, PasskeysResponse, SetupFinishResponse, SetupOptionsResponse } from '../../src/shared/api.ts'
import { runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { REPEAT_LIFETIME } from '../../src/worker/room/index.ts'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import { Browser, createRoom, invite, openInvite, openRoom, roomOrigin, SEALED_NAME, setPassphrase, WRAPPED_KEY } from './support/client.ts'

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

describe('a registration that arrives again, because its answer was lost', () => {
  it('sets up the room once, and lets the creator in', async () => {
    const browser = new Browser()
    const { roomId, setupToken } = await createRoom(browser)
    const origin = roomOrigin(roomId)
    const options = await browser.post<SetupOptionsResponse>(`${origin}/api/room/setup/options`, { setupToken })
    const body = {
      setupToken,
      credential: await new SoftAuthenticator().create(origin, options.body.options),
      wrappedKey: WRAPPED_KEY,
      name: SEALED_NAME,
    }
    const finish = (by: Browser, sent: object = body) => by.post<SetupFinishResponse & ApiErrorBody>(`${origin}/api/room/setup/finish`, sent)
    const first = await finish(new Browser())
    const again = await finish(browser)
    expect(again).toMatchObject({ status: 200, body: first.body })
    expect((await browser.site(roomId)).body).toMatchObject({ session: first.body.session })
    expect(await counts(roomId)).toEqual({
      users: 1,
      passkeys: 1,
      passes: 1,
      messages: 0,
    })

    expect((await finish(new Browser(), { ...body, wrappedKey: OTHER_KEY })).body).toEqual({ error: 'setup_unavailable' })
    later()
    expect((await finish(new Browser())).body).toEqual({ error: 'setup_unavailable' })
  })

  it('lets the invited person join once, also when both arrive together', async () => {
    const owner = new Browser()
    const { roomId } = await openRoom(owner, new SoftAuthenticator())
    await setPassphrase(owner, roomId)
    const origin = roomOrigin(roomId)
    const { inviteId, verifier, userId } = await invite(owner, roomId)
    const guest = new Browser()
    const opened = await openInvite(guest, roomId, { inviteId, verifier })
    const body = {
      inviteId,
      verifier,
      credential: await new SoftAuthenticator().create(origin, opened.body.options),
      wrappedKey: WRAPPED_KEY,
    }
    const finish = (by: Browser, sent: object = body) => by.post<InviteFinishResponse & ApiErrorBody>(`${origin}/api/room/invite/finish`, sent)
    const answers = await Promise.all([
      finish(new Browser()),
      finish(new Browser()),
    ])
    answers.push(await finish(guest))
    for (const answer of answers) {
      expect(answer).toMatchObject({
        status: 200,
        body: {
          session: { userId, admin: false },
        },
      })
    }
    expect((await guest.site(roomId)).body).toMatchObject({
      session: { userId },
    })
    expect(await counts(roomId)).toEqual({
      users: 2,
      passkeys: 2,
      passes: 2,
      messages: 1,
    })

    expect((await finish(new Browser(), { ...body, wrappedKey: OTHER_KEY })).body).toEqual({ error: 'invite_unavailable' })
    later()
    expect((await finish(new Browser())).body).toEqual({ error: 'invite_unavailable' })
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

  it('brings nobody back who was suspended meanwhile', async () => {
    const owner = new Browser()
    const { roomId } = await openRoom(owner, new SoftAuthenticator())
    await setPassphrase(owner, roomId)
    const origin = roomOrigin(roomId)
    const { inviteId, verifier, userId } = await invite(owner, roomId)
    const guest = new Browser()
    const opened = await openInvite(guest, roomId, { inviteId, verifier })
    const body = {
      inviteId,
      verifier,
      credential: await new SoftAuthenticator().create(origin, opened.body.options),
      wrappedKey: WRAPPED_KEY,
    }
    expect((await guest.post(`${origin}/api/room/invite/finish`, body)).status).toBe(200)
    expect((await owner.post(`${origin}/api/room/admin/members/suspend`, { userId })).status).toBe(200)
    expect((await guest.post<ApiErrorBody>(`${origin}/api/room/invite/finish`, body)).body).toEqual({ error: 'invite_unavailable' })
    expect((await guest.site(roomId)).body).toMatchObject({ session: null })
  })
})
