import type { ApiErrorBody, InvitePeekResponse } from '../../src/shared/api.ts'
import { runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomToken } from '../../src/shared/base64url.ts'
import { decodeUserHandle, newUserId } from '../../src/shared/handle.ts'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import {
  addPasskey,
  adminState,
  Browser,
  enter,
  invite,
  join,
  newInvite,
  NO_LINKS,
  openInvite,
  openRoom,
  roomOrigin,
  SEALED_NAME,
  SEALED_PASSPHRASE,
  sendInvite,
  setPassphrase,
  WRAPPED_KEY,
} from './support/client.ts'

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE

function startClock(): number {
  const now = Date.UTC(2027, 0, 1)
  vi.useFakeTimers({
    now,
    toFake: ['Date'],
  })
  return now
}

function peek(browser: Browser, roomId: string, inviteId: string) {
  return browser.post<InvitePeekResponse & ApiErrorBody>(`${roomOrigin(roomId)}/api/room/invite/peek`, { inviteId })
}

async function roomWithPassphrase(name?: string) {
  const admin = new Browser()
  const authenticator = new SoftAuthenticator()
  const room = await openRoom(admin, authenticator, name)
  expect((await setPassphrase(admin, room.roomId)).status).toBe(200)
  return {
    admin,
    authenticator,
    roomId: room.roomId,
    origin: roomOrigin(room.roomId),
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('the admin area', () => {
  it('shows the passphrase and the members to an admin who has just authenticated', async () => {
    const admin = new Browser()
    const room = await openRoom(admin, new SoftAuthenticator())
    const before = await adminState(admin, room.roomId)
    expect(before.status).toBe(200)
    expect(before.body.passphrase).toBeNull()
    expect(before.body.memberLimit).toBe(50)
    expect(before.body.members).toEqual([
      {
        userId: before.body.userId,
        name: SEALED_NAME,
        displayName: null,
        icon: false,
        admin: true,
        status: 'active',
        invite: null,
        passes: [
          expect.objectContaining({ device: 'ios/safari', current: true }),
        ],
      },
    ])
    expect(before.body.joiningPaused).toBe(false)

    const after = await setPassphrase(admin, room.roomId)
    expect(after.body.passphrase).toBe(SEALED_PASSPHRASE)
    expect((await adminState(admin, room.roomId)).body.passphrase).toBe(SEALED_PASSPHRASE)
  })

  it('is closed to visitors, to members who are not admins, and to an admin who authenticated long ago', async () => {
    const start = startClock()
    const { admin, authenticator, roomId } = await roomWithPassphrase()
    const member = new Browser()
    expect((await join(member, new SoftAuthenticator(), roomId, await invite(admin, roomId))).status).toBe(200)

    for (const [browser, status, error] of [
      [
        new Browser(),
        401,
        'not_entered',
      ],
      [member, 403, 'forbidden'],
    ] as const) {
      for (const reply of [
        await adminState(browser, roomId),
        await setPassphrase(browser, roomId),
        await sendInvite(browser, roomId, newInvite()),
      ]) {
        expect(reply.status).toBe(status)
        expect(reply.body).toEqual({ error })
      }
    }

    vi.setSystemTime(start + 10 * MINUTE)
    for (const reply of [
      await adminState(admin, roomId),
      await setPassphrase(admin, roomId),
      await sendInvite(admin, roomId, newInvite()),
    ]) {
      expect(reply.status).toBe(403)
      expect(reply.body).toEqual({ error: 'auth_required' })
    }
    expect((await enter(admin, authenticator, roomId)).status).toBe(200)
    expect((await adminState(admin, roomId)).body.members).toHaveLength(2)
  })

  it('refuses malformed input', async () => {
    const { admin, roomId, origin } = await roomWithPassphrase()
    for (const passphrase of [
      undefined,
      '',
      'short',
      'x'.repeat(573),
      'x'.repeat(575),
      `${'x'.repeat(573)}!`,
      'not base64 !'.repeat(6),
    ])
      expect((await admin.post(`${origin}/api/room/admin/passphrase`, { passphrase })).status, String(passphrase)).toBe(400)

    const good = newInvite()
    for (const body of [
      { ...good, userId: 'nobody' },
      { ...good, inviteId: 'short' },
      { ...good, verifier: undefined },
      {
        ...good,
        wrappedKey: { keyVersion: 2, data: good.wrappedKey.data },
      },
      {
        ...good,
        name: 'x'.repeat(253),
      },
      { ...good, name: 7 },
      good,
    ]) {
      const reply = await admin.post<ApiErrorBody>(`${origin}/api/room/admin/invites`, body)
      expect(reply.status).toBe(400)
      expect(reply.body).toEqual({ error: 'bad_request' })
    }
    expect((await adminState(admin, roomId)).body.members).toHaveLength(1)
  })
})

describe('inviting a member', () => {
  it('needs a passphrase first', async () => {
    const admin = new Browser()
    const room = await openRoom(admin, new SoftAuthenticator())
    const reply = await sendInvite(admin, room.roomId, newInvite())
    expect(reply.status).toBe(409)
    expect(reply.body).toEqual({ error: 'passphrase_required' })
  })

  it('lets the invited person register a passkey and enter as that member', async () => {
    const { admin, roomId, origin } = await roomWithPassphrase('Climbing club')
    const created = await invite(admin, roomId)
    const listed = (await adminState(admin, roomId)).body.members[1]!
    expect(listed).toMatchObject({
      userId: created.userId,
      name: SEALED_NAME,
      displayName: null,
      icon: false,
      admin: false,
      status: 'invited',
    })
    expect(listed.invite).toMatchObject({ failures: 0 })

    const guest = new Browser()
    const authenticator = new SoftAuthenticator()
    expect((await peek(guest, roomId, created.inviteId)).body).toEqual({ roomName: 'Climbing club' })
    const opened = await openInvite(guest, roomId, created)
    expect(opened.status).toBe(200)
    expect(opened.setCookie).toEqual([])
    expect(opened.body.userId).toBe(created.userId)
    expect(opened.body.wrappedKey).toEqual(created.wrappedKey)
    expect(decodeUserHandle(opened.body.options.user.id)).toEqual({ roomId, userId: created.userId })
    expect(opened.body.options).toMatchObject({
      user: { name: 'Climbing club' },
      excludeCredentials: [],
    })

    const wrappedKey = {
      keyVersion: 1,
      data: 'g'.repeat(80),
    }
    const credential = await authenticator.create(origin, opened.body.options)
    const finished = await guest.post<{ session: unknown }>(`${origin}/api/room/invite/finish`, {
      inviteId: created.inviteId,
      verifier: created.verifier,
      credential,
      wrappedKey,
    })
    expect(finished.status).toBe(200)
    const session = { userId: created.userId, admin: false, roomName: 'Climbing club' }
    expect(finished.body).toEqual({ session })
    expect(finished.setCookie[0]).toMatch(/^__Host-pass=[\w-]{43}; Max-Age=34560000; Path=\/; HttpOnly; Secure; SameSite=Strict$/)
    expect((await guest.site(roomId)).body).toEqual({
      kind: 'room',
      roomId,
      session,
      legal: NO_LINKS,
    })

    const again = await enter(new Browser(), authenticator, roomId)
    expect(again.body).toEqual({ session, wrappedKey })
    expect((await addPasskey(guest, new SoftAuthenticator(), roomId)).body).toEqual({ count: 2, limit: 5 })
    expect((await adminState(admin, roomId)).body.members[1]).toEqual({
      userId: created.userId,
      name: SEALED_NAME,
      displayName: null,
      icon: false,
      admin: false,
      status: 'active',
      invite: null,
      passes: [
        expect.objectContaining({ device: 'ios/safari', current: false }),
        expect.objectContaining({ device: 'ios/safari', current: false }),
      ],
    })
  })

  it('works once', async () => {
    const { admin, roomId } = await roomWithPassphrase()
    const created = await invite(admin, roomId)
    expect((await join(new Browser(), new SoftAuthenticator(), roomId, created)).status).toBe(200)

    const late = new Browser()
    for (const reply of [
      await peek(late, roomId, created.inviteId),
      await openInvite(late, roomId, created),
      await join(late, new SoftAuthenticator(), roomId, created),
    ]) {
      expect(reply.status).toBe(404)
      expect(reply.body).toEqual({ error: 'invite_unavailable' })
    }
    await runInDurableObject(exports.Room.getByName(roomId), (_, state) => {
      expect(state.storage.sql.exec('SELECT COUNT(*) AS n FROM invites').one().n).toBe(0)
    })
  })

  it('tells nothing to someone without the link', async () => {
    const { admin, roomId } = await roomWithPassphrase('Secret society')
    const created = await invite(admin, roomId)
    const stranger = new Browser()
    for (const inviteId of [
      randomToken(),
      created.verifier,
      'short',
      undefined,
    ]) {
      const reply = await peek(stranger, roomId, inviteId as string)
      expect(reply.status).toBe(404)
      expect(reply.body).toEqual({ error: 'invite_unavailable' })
    }
    const unknownRoom = await peek(stranger, 'k7m2p9xq', created.inviteId)
    expect(unknownRoom.status).toBe(404)
    expect(unknownRoom.body).toEqual({ error: 'invite_unavailable' })

    const otherAdmin = new Browser()
    const other = await openRoom(otherAdmin, new SoftAuthenticator())
    expect((await peek(stranger, other.roomId, created.inviteId)).status).toBe(404)
  })

  it('keeps only a hash of the value that proves the passphrase', async () => {
    const { admin, roomId } = await roomWithPassphrase()
    const created = await invite(admin, roomId)
    await runInDurableObject(exports.Room.getByName(roomId), (_, state) => {
      const row = state.storage.sql.exec('SELECT id, verifier_hash, wrapped_key FROM invites').one()
      expect(row.id).toBe(created.inviteId)
      expect(row.verifier_hash).toMatch(/^[\w-]{43}$/)
      expect(row.verifier_hash).not.toBe(created.verifier)
      expect(row.wrapped_key).toBe(created.wrappedKey.data)
    })
  })

  it('expires after 30 days', async () => {
    const start = startClock()
    const { admin, roomId } = await roomWithPassphrase()
    const created = await invite(admin, roomId)
    const listed = (await adminState(admin, roomId)).body.members[1]!
    expect(listed.invite).toEqual({ expiresAt: start + 30 * DAY, failures: 0 })

    vi.setSystemTime(start + 30 * DAY - 1)
    expect((await peek(new Browser(), roomId, created.inviteId)).status).toBe(200)
    vi.setSystemTime(start + 30 * DAY)
    expect((await peek(new Browser(), roomId, created.inviteId)).status).toBe(404)
    expect((await join(new Browser(), new SoftAuthenticator(), roomId, created)).body).toEqual({ error: 'invite_unavailable' })
  })

  it('cannot be aimed at the admin who sends it, or reuse the link of another member', async () => {
    const { admin, roomId } = await roomWithPassphrase()
    const self = (await adminState(admin, roomId)).body.userId
    const own = await sendInvite(admin, roomId, newInvite(self), null)
    expect(own.status).toBe(403)
    expect(own.body).toEqual({ error: 'forbidden' })

    const first = await invite(admin, roomId)
    const clash = await sendInvite(admin, roomId, {
      ...newInvite(),
      inviteId: first.inviteId,
    })
    expect(clash.status).toBe(400)
    const nameless = await sendInvite(admin, roomId, newInvite(), null)
    expect(nameless.status).toBe(400)
    expect((await adminState(admin, roomId)).body.members).toHaveLength(2)
  })

  it('stops at 50 members', async () => {
    const { admin, roomId } = await roomWithPassphrase()
    for (let total = 2; total <= 50; total++)
      await invite(admin, roomId)
    const reply = await sendInvite(admin, roomId, newInvite())
    expect(reply.status).toBe(409)
    expect(reply.body).toEqual({ error: 'member_limit' })
    const state = (await adminState(admin, roomId)).body
    expect(state.members).toHaveLength(50)
    await invite(admin, roomId, state.members[49]!.userId)
  })
})

describe('the passphrase check', () => {
  it('counts wrong answers for the invitation and closes it after ten', async () => {
    const { admin, roomId } = await roomWithPassphrase()
    const created = await invite(admin, roomId)
    const guest = new Browser()
    const wrong = {
      inviteId: created.inviteId,
      verifier: randomToken(),
    }

    for (let failures = 1; failures <= 4; failures++) {
      const reply = await openInvite(guest, roomId, wrong)
      expect(reply.status).toBe(403)
      expect(reply.body).toEqual({ error: 'wrong_passphrase', remaining: 10 - failures })
    }
    expect((await openInvite(guest, roomId, created)).status).toBe(200)
    expect((await adminState(admin, roomId)).body.members[1]!.invite).toMatchObject({ failures: 4 })

    const viaFinish = await guest.post<ApiErrorBody>(`${roomOrigin(roomId)}/api/room/invite/finish`, {
      ...wrong,
      credential: await new SoftAuthenticator().create(roomOrigin(roomId), (await openInvite(guest, roomId, created)).body.options),
      wrappedKey: WRAPPED_KEY,
    })
    expect(viaFinish.status).toBe(403)
    expect(viaFinish.body).toEqual({ error: 'wrong_passphrase', remaining: 5 })

    for (let failures = 6; failures <= 10; failures++)
      expect((await openInvite(new Browser(), roomId, wrong)).body).toEqual({ error: 'wrong_passphrase', remaining: 10 - failures })

    for (const reply of [
      await openInvite(guest, roomId, created),
      await peek(guest, roomId, created.inviteId),
    ]) {
      expect(reply.status).toBe(404)
      expect(reply.body).toEqual({ error: 'invite_unavailable' })
    }
    expect((await adminState(admin, roomId)).body.members[1]).toMatchObject({ status: 'invited', invite: null })
  })

  it('does not let one invitation use up the attempts of another', async () => {
    const { admin, roomId } = await roomWithPassphrase()
    const first = await invite(admin, roomId)
    const second = await invite(admin, roomId)
    for (let i = 0; i < 10; i++) {
      await openInvite(new Browser(), roomId, {
        inviteId: first.inviteId,
        verifier: randomToken(),
      })
    }
    expect((await peek(new Browser(), roomId, first.inviteId)).status).toBe(404)
    expect((await join(new Browser(), new SoftAuthenticator(), roomId, second)).status).toBe(200)
  })
})

describe('registering from an invitation', () => {
  it('accepts a challenge once, and only one issued for this invitation step', async () => {
    const { admin, roomId, origin } = await roomWithPassphrase()
    const created = await invite(admin, roomId)
    const guest = new Browser()
    const finish = (credential: unknown, wrappedKey: unknown = WRAPPED_KEY) => guest.post<ApiErrorBody>(`${origin}/api/room/invite/finish`, {
      inviteId: created.inviteId,
      verifier: created.verifier,
      credential,
      wrappedKey,
    })
    const opened = await openInvite(guest, roomId, created)

    const auth = await guest.post<{ options: { challenge: string } }>(`${origin}/api/room/auth/options`)
    const withAuthChallenge = await new SoftAuthenticator().create(origin, { ...opened.body.options, challenge: auth.body.options.challenge })
    expect((await finish(withAuthChallenge)).body).toEqual({ error: 'challenge_expired' })

    const add = await admin.post<{ options: { challenge: string } }>(`${origin}/api/room/passkeys/options`)
    const withAddChallenge = await new SoftAuthenticator().create(origin, { ...opened.body.options, challenge: add.body.options.challenge })
    expect((await finish(withAddChallenge)).body).toEqual({ error: 'challenge_expired' })

    const elsewhere = await new SoftAuthenticator().create('http://w3e5r7t9.app.localhost', opened.body.options)
    expect((await finish(elsewhere)).body).toEqual({ error: 'verification_failed' })

    const credential = await new SoftAuthenticator().create(origin, opened.body.options)
    for (const wrappedKey of [
      undefined,
      {
        keyVersion: 1,
        data: 'k'.repeat(79),
      },
    ]) {
      const reply = await guest.post<ApiErrorBody>(`${origin}/api/room/invite/finish`, {
        inviteId: created.inviteId,
        verifier: created.verifier,
        credential,
        wrappedKey,
      })
      expect(reply.status).toBe(400)
      expect(reply.body).toEqual({ error: 'bad_request' })
    }
    expect((await finish(credential)).status).toBe(200)
    expect((await finish(credential, {
      keyVersion: 1,
      data: 'x'.repeat(80),
    })).body).toEqual({ error: 'invite_unavailable' })
    expect((await finish(await new SoftAuthenticator().create(origin, opened.body.options))).body).toEqual({ error: 'invite_unavailable' })
    expect((await adminState(admin, roomId)).body.members[1]).toMatchObject({ status: 'active', invite: null })
  })

  it('cannot be used to take over the challenge of the admin area', async () => {
    const { admin, roomId, origin } = await roomWithPassphrase()
    const created = await invite(admin, roomId)
    const opened = await openInvite(new Browser(), roomId, created)
    const credential = await new SoftAuthenticator().create(origin, opened.body.options)
    const asAdmin = await admin.post<ApiErrorBody>(`${origin}/api/room/passkeys/finish`, { credential, wrappedKey: WRAPPED_KEY })
    expect(asAdmin.body).toEqual({ error: 'challenge_expired' })
  })
})

describe('what an admin action does to invitations and members', () => {
  it('issuing an invitation again closes the old link', async () => {
    const { admin, roomId } = await roomWithPassphrase()
    const first = await invite(admin, roomId)
    await openInvite(new Browser(), roomId, {
      inviteId: first.inviteId,
      verifier: randomToken(),
    })
    const second = await invite(admin, roomId, first.userId)

    expect((await peek(new Browser(), roomId, first.inviteId)).status).toBe(404)
    expect((await join(new Browser(), new SoftAuthenticator(), roomId, first)).body).toEqual({ error: 'invite_unavailable' })
    const state = (await adminState(admin, roomId)).body
    expect(state.members).toHaveLength(2)
    expect(state.members[1]).toMatchObject({
      userId: first.userId,
      name: SEALED_NAME,
      status: 'invited',
      invite: { failures: 0 },
    })
    expect((await join(new Browser(), new SoftAuthenticator(), roomId, second)).status).toBe(200)
  })

  it('inviting a member who is already in removes every passkey and entry pass of that member', async () => {
    const { admin, authenticator: adminAuthenticator, roomId } = await roomWithPassphrase()
    const created = await invite(admin, roomId)
    const phone = new Browser()
    const phoneAuthenticator = new SoftAuthenticator()
    const laptopAuthenticator = new SoftAuthenticator()
    expect((await join(phone, phoneAuthenticator, roomId, created)).status).toBe(200)
    expect((await addPasskey(phone, laptopAuthenticator, roomId)).status).toBe(200)
    const laptop = new Browser()
    expect((await enter(laptop, laptopAuthenticator, roomId)).status).toBe(200)

    const again = await invite(admin, roomId, created.userId)
    for (const browser of [phone, laptop])
      expect((await browser.site(roomId)).body).toMatchObject({ session: null })
    for (const authenticator of [phoneAuthenticator, laptopAuthenticator]) {
      const reply = await enter(new Browser(), authenticator, roomId)
      expect(reply.status).toBe(401)
      expect(reply.body).toEqual({ error: 'unknown_credential' })
    }
    expect((await admin.site(roomId)).body).toMatchObject({
      session: { admin: true },
    })
    expect((await enter(new Browser(), adminAuthenticator, roomId)).status).toBe(200)

    const back = await join(new Browser(), phoneAuthenticator, roomId, again)
    expect(back.status).toBe(200)
    expect(back.body.session).toMatchObject({ userId: created.userId, admin: false })
    expect(phoneAuthenticator.credentials().filter(credential => credential.rpId === 'app.localhost')).toHaveLength(1)
    await runInDurableObject(exports.Room.getByName(roomId), (_, state) => {
      expect(state.storage.sql.exec('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?', created.userId).one().n).toBe(1)
      expect(state.storage.sql.exec('SELECT COUNT(*) AS n FROM users').one().n).toBe(2)
    })
  })

  it('changing the passphrase closes every unused invitation and leaves members as they are', async () => {
    const { admin, roomId } = await roomWithPassphrase()
    const joined = await invite(admin, roomId)
    const member = new Browser()
    const memberAuthenticator = new SoftAuthenticator()
    expect((await join(member, memberAuthenticator, roomId, joined)).status).toBe(200)
    const pending = [await invite(admin, roomId), await invite(admin, roomId)]

    const changed = await setPassphrase(admin, roomId, 'q'.repeat(574))
    expect(changed.body.passphrase).toBe('q'.repeat(574))
    expect(changed.body.members.map(row => [row.status, row.invite])).toEqual([
      ['active', null],
      ['active', null],
      ['invited', null],
      ['invited', null],
    ])
    for (const created of pending) {
      expect((await peek(new Browser(), roomId, created.inviteId)).status).toBe(404)
      expect((await join(new Browser(), new SoftAuthenticator(), roomId, created)).body).toEqual({ error: 'invite_unavailable' })
    }
    expect((await member.site(roomId)).body).toMatchObject({
      session: { userId: joined.userId },
    })
    expect((await enter(new Browser(), memberAuthenticator, roomId)).status).toBe(200)

    const reissued = await invite(admin, roomId, pending[0]!.userId)
    expect((await join(new Browser(), new SoftAuthenticator(), roomId, reissued)).status).toBe(200)
  })

  it('an unknown member cannot be invited again', async () => {
    const { admin, roomId } = await roomWithPassphrase()
    const reply = await sendInvite(admin, roomId, newInvite(newUserId()), null)
    expect(reply.status).toBe(400)
  })
})
