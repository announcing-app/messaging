import type { ApiErrorBody, InvitePeekResponse, PassesResponse } from '../../src/shared/api.ts'
import { runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomToken } from '../../src/shared/base64url.ts'
import { newUserId } from '../../src/shared/handle.ts'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import {
  addMember,
  addPasskey,
  admin,
  adminState,
  Browser,
  enter,
  invite,
  join,
  openInvite,
  openRoom,
  roomOrigin,
  SEALED_NAME,
  setPassphrase,
} from './support/client.ts'

const MINUTE = 60 * 1000
const OTHER_NAME = 'n'.repeat(254)

function peek(browser: Browser, roomId: string, inviteId: string) {
  return browser.post<InvitePeekResponse & ApiErrorBody>(`${roomOrigin(roomId)}/api/room/invite/peek`, { inviteId })
}

function passes(browser: Browser, roomId: string) {
  return browser.get<PassesResponse & ApiErrorBody>(`${roomOrigin(roomId)}/api/room/passes`)
}

function revokePass(browser: Browser, roomId: string, passId: unknown) {
  return browser.post<PassesResponse & ApiErrorBody>(`${roomOrigin(roomId)}/api/room/passes/revoke`, { passId })
}

function leave(browser: Browser, roomId: string) {
  return browser.post<ApiErrorBody>(`${roomOrigin(roomId)}/api/room/leave`)
}

async function room(name?: string) {
  const owner = new Browser()
  const authenticator = new SoftAuthenticator()
  const { roomId } = await openRoom(owner, authenticator, name)
  expect((await setPassphrase(owner, roomId)).status).toBe(200)
  const ownerId = (await adminState(owner, roomId)).body.userId
  return {
    owner,
    authenticator,
    roomId,
    ownerId,
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('what an admin action does to invitations and members', () => {
  it('pausing entry closes every unused invitation until entry is resumed, and leaves members in', async () => {
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    const pending = await invite(owner, roomId)

    const paused = await admin(owner, roomId, 'joining', { paused: true })
    expect(paused.status).toBe(200)
    expect(paused.body.joiningPaused).toBe(true)
    expect(paused.body.members[2]!.invite).toMatchObject({ failures: 0 })

    const guest = new Browser()
    for (const reply of [
      await peek(guest, roomId, pending.inviteId),
      await openInvite(guest, roomId, pending),
      await openInvite(guest, roomId, {
        inviteId: pending.inviteId,
        verifier: randomToken(),
      }),
      await join(guest, new SoftAuthenticator(), roomId, pending),
    ]) {
      expect(reply.status).toBe(403)
      expect(reply.body).toEqual({ error: 'joining_paused' })
    }
    expect((await peek(guest, roomId, randomToken())).body).toEqual({ error: 'invite_unavailable' })
    expect((await member.browser.site(roomId)).body).toMatchObject({
      session: { userId: member.userId },
    })
    expect((await enter(new Browser(), member.authenticator, roomId)).status).toBe(200)
    const during = await invite(owner, roomId)
    expect((await peek(guest, roomId, during.inviteId)).status).toBe(403)

    const resumed = await admin(owner, roomId, 'joining', { paused: false })
    expect(resumed.body.joiningPaused).toBe(false)
    expect(resumed.body.members[2]!.invite).toMatchObject({ failures: 0 })
    expect((await peek(guest, roomId, pending.inviteId)).status).toBe(200)
    expect((await join(guest, new SoftAuthenticator(), roomId, pending)).status).toBe(200)
    expect((await join(new Browser(), new SoftAuthenticator(), roomId, during)).status).toBe(200)
  })

  it('revoking an entry pass signs out that device only, and the passkey still works', async () => {
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    const laptop = new Browser()
    laptop.userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
    expect((await enter(laptop, member.authenticator, roomId)).status).toBe(200)

    const listed = (await adminState(owner, roomId)).body.members[1]!.passes
    expect(listed.map(pass => [pass.device, pass.current])).toEqual([
      ['windows/chrome', false],
      ['ios/safari', false],
    ])
    const after = await admin(owner, roomId, 'passes/revoke', { userId: member.userId, passId: listed[0]!.id })
    expect(after.status).toBe(200)
    expect(after.body.members[1]!.passes.map(pass => pass.device)).toEqual(['ios/safari'])

    expect((await laptop.site(roomId)).body).toMatchObject({ session: null })
    expect((await member.browser.site(roomId)).body).toMatchObject({
      session: { userId: member.userId },
    })
    expect((await owner.site(roomId)).body).toMatchObject({
      session: { admin: true },
    })
    expect((await enter(laptop, member.authenticator, roomId)).status).toBe(200)

    const wrongOwner = await admin(owner, roomId, 'passes/revoke', { userId: (await adminState(owner, roomId)).body.userId, passId: listed[1]!.id })
    expect(wrongOwner.status).toBe(200)
    expect((await member.browser.site(roomId)).body).toMatchObject({
      session: { userId: member.userId },
    })
  })

  it('suspending a member closes their invitation and removes their passkeys and entry passes', async () => {
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    const other = await addMember(owner, roomId)
    const second = new SoftAuthenticator()
    expect((await addPasskey(member.browser, second, roomId)).status).toBe(200)
    const pending = await invite(owner, roomId)

    const suspended = await admin(owner, roomId, 'members/suspend', { userId: member.userId })
    expect(suspended.status).toBe(200)
    expect(suspended.body.members[1]).toMatchObject({
      userId: member.userId,
      name: SEALED_NAME,
      status: 'suspended',
      admin: false,
      invite: null,
      passes: [],
    })
    expect((await member.browser.site(roomId)).body).toMatchObject({ session: null })
    for (const authenticator of [member.authenticator, second]) {
      const reply = await enter(new Browser(), authenticator, roomId)
      expect(reply.status).toBe(401)
      expect(reply.body).toEqual({ error: 'unknown_credential' })
    }

    const closed = await admin(owner, roomId, 'members/suspend', { userId: pending.userId })
    expect(closed.body.members[3]).toMatchObject({ status: 'suspended', invite: null })
    expect((await peek(new Browser(), roomId, pending.inviteId)).status).toBe(404)
    expect((await join(new Browser(), new SoftAuthenticator(), roomId, pending)).body).toEqual({ error: 'invite_unavailable' })

    expect((await other.browser.site(roomId)).body).toMatchObject({
      session: { userId: other.userId },
    })
    expect((await enter(new Browser(), other.authenticator, roomId)).status).toBe(200)
    expect((await admin(owner, roomId, 'members/suspend', { userId: member.userId })).status).toBe(400)
    await runInDurableObject(exports.Room.getByName(roomId), (_, state) => {
      expect(state.storage.sql.exec('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?', member.userId).one().n).toBe(0)
      expect(state.storage.sql.exec('SELECT COUNT(*) AS n FROM users').one().n).toBe(4)
    })
  })

  it('a suspended member comes back as the same member through a new invitation', async () => {
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    await admin(owner, roomId, 'members/suspend', { userId: member.userId })

    const again = await invite(owner, roomId, member.userId)
    expect((await adminState(owner, roomId)).body.members[1]).toMatchObject({ userId: member.userId, status: 'invited', name: SEALED_NAME })
    const back = await join(member.browser, member.authenticator, roomId, again)
    expect(back.status).toBe(200)
    expect(back.body.session).toEqual({ userId: member.userId, admin: false, roomName: 'Test room' })
    expect((await adminState(owner, roomId)).body.members).toHaveLength(2)
  })

  it('a suspended member does not count towards the limit of 50', async () => {
    const { owner, roomId } = await room()
    const first = await invite(owner, roomId)
    for (let total = 3; total <= 50; total++)
      await invite(owner, roomId)
    await admin(owner, roomId, 'members/suspend', { userId: first.userId })
    const extra = await invite(owner, roomId)
    expect((await adminState(owner, roomId)).body.members).toHaveLength(51)

    const back = await admin(owner, roomId, 'invites', {
      userId: first.userId,
      inviteId: randomToken(),
      verifier: randomToken(),
      wrappedKey: extra.wrappedKey,
    })
    expect(back.status).toBe(409)
    expect(back.body).toEqual({ error: 'member_limit' })
  })

  it('revoking an invitation closes the link and keeps the person in the list', async () => {
    const { owner, roomId } = await room()
    const pending = await invite(owner, roomId)
    const revoked = await admin(owner, roomId, 'invites/revoke', { userId: pending.userId })
    expect(revoked.status).toBe(200)
    expect(revoked.body.members[1]).toMatchObject({ status: 'invited', invite: null })
    expect((await peek(new Browser(), roomId, pending.inviteId)).status).toBe(404)
    const again = await invite(owner, roomId, pending.userId)
    expect((await join(new Browser(), new SoftAuthenticator(), roomId, again)).status).toBe(200)
  })
})

describe('usernames', () => {
  it('an admin sets the name of any member, including their own', async () => {
    const { owner, roomId, ownerId } = await room()
    const member = await addMember(owner, roomId)
    const own = await admin(owner, roomId, 'members/rename', { userId: ownerId, name: OTHER_NAME })
    expect(own.status).toBe(200)
    expect(own.body.members[0]!.name).toBe(OTHER_NAME)
    const theirs = await admin(owner, roomId, 'members/rename', { userId: member.userId, name: OTHER_NAME })
    expect(theirs.body.members[1]!.name).toBe(OTHER_NAME)

    for (const body of [
      {
        userId: member.userId,
        name: 'x'.repeat(253),
      },
      { userId: member.userId },
      { userId: 'nobody', name: OTHER_NAME },
      {
        userId: newUserId(),
        name: OTHER_NAME,
      },
    ]) {
      const reply = await admin(owner, roomId, 'members/rename', body)
      expect(reply.status).toBe(400)
      expect(reply.body).toEqual({ error: 'bad_request' })
    }
  })
})

describe('admins', () => {
  it('an admin makes another member an admin, who can then manage the room', async () => {
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    expect((await adminState(member.browser, roomId)).status).toBe(403)

    const granted = await admin(owner, roomId, 'members/role', { userId: member.userId, admin: true })
    expect(granted.status).toBe(200)
    expect(granted.body.members[1]!.admin).toBe(true)
    expect((await member.browser.site(roomId)).body).toMatchObject({
      session: { admin: true },
    })
    expect((await adminState(member.browser, roomId)).status).toBe(200)
    expect((await enter(new Browser(), member.authenticator, roomId)).body.session).toMatchObject({ admin: true })
  })

  it('an admin hands over by removing their own role, but the last admin cannot', async () => {
    const { owner, roomId, ownerId } = await room()
    const member = await addMember(owner, roomId)
    const alone = await admin(owner, roomId, 'members/role', { userId: ownerId, admin: false })
    expect(alone.status).toBe(409)
    expect(alone.body).toEqual({ error: 'last_admin' })

    await admin(owner, roomId, 'members/role', { userId: member.userId, admin: true })
    const handed = await admin(owner, roomId, 'members/role', { userId: ownerId, admin: false })
    expect(handed.status).toBe(200)
    expect(handed.body.members.map(row => row.admin)).toEqual([false, true])
    expect((await adminState(owner, roomId)).body).toEqual({ error: 'forbidden' })
    expect((await owner.site(roomId)).body).toMatchObject({
      session: { admin: false },
    })

    const last = await admin(member.browser, roomId, 'members/role', { userId: member.userId, admin: false })
    expect(last.body).toEqual({ error: 'last_admin' })
    const removedOther = await admin(member.browser, roomId, 'members/role', { userId: ownerId, admin: true })
    expect(removedOther.body.members.map(row => row.admin)).toEqual([true, true])
    expect((await admin(member.browser, roomId, 'members/role', { userId: ownerId, admin: false })).body.members.map(row => row.admin)).toEqual([false, true])
  })

  it('only a member who is in can become an admin, and a suspended admin loses the role', async () => {
    const { owner, roomId } = await room()
    const pending = await invite(owner, roomId)
    expect((await admin(owner, roomId, 'members/role', { userId: pending.userId, admin: true })).status).toBe(400)
    expect((await admin(owner, roomId, 'members/role', {
      userId: newUserId(),
      admin: true,
    })).status).toBe(400)

    const member = await addMember(owner, roomId)
    await admin(owner, roomId, 'members/role', { userId: member.userId, admin: true })
    const suspended = await admin(owner, roomId, 'members/suspend', { userId: member.userId })
    expect(suspended.body.members[2]).toMatchObject({ status: 'suspended', admin: false })
    const back = await join(new Browser(), member.authenticator, roomId, await invite(owner, roomId, member.userId))
    expect(back.body.session).toMatchObject({ admin: false })
  })

  it('an admin who is invited again comes back as an ordinary member', async () => {
    const { owner, roomId, ownerId } = await room()
    const member = await addMember(owner, roomId)
    await admin(owner, roomId, 'members/role', { userId: member.userId, admin: true })
    const again = await invite(owner, roomId, member.userId)
    expect((await admin(owner, roomId, 'members/role', { userId: ownerId, admin: false })).body).toEqual({ error: 'last_admin' })

    const back = await join(new Browser(), member.authenticator, roomId, again)
    expect(back.body.session).toMatchObject({ admin: false })
    expect((await admin(owner, roomId, 'members/role', { userId: ownerId, admin: false })).body).toEqual({ error: 'last_admin' })
  })

  it('whoever stops being an admin takes their open invitations with them', async () => {
    const { owner, roomId } = await room()
    const ends: [string, (browser: Browser, userId: string) => Promise<unknown>][] = [
      [
        'suspended',
        (_, userId) => admin(owner, roomId, 'members/suspend', { userId }),
      ],
      [
        'left',
        browser => browser.post(`${roomOrigin(roomId)}/api/room/leave`),
      ],
      [
        'lost the role',
        (_, userId) => admin(owner, roomId, 'members/role', { userId, admin: false }),
      ],
      [
        'invited again',
        (_, userId) => invite(owner, roomId, userId),
      ],
    ]
    const kept = await invite(owner, roomId)
    for (const [how, end] of ends) {
      const other = await addMember(owner, roomId)
      await admin(owner, roomId, 'members/role', { userId: other.userId, admin: true })
      const fresh = await invite(other.browser, roomId)
      const victim = await addMember(owner, roomId)
      const again = await invite(other.browser, roomId, victim.userId)
      await end(other.browser, other.userId)
      for (const link of [fresh, again])
        expect((await join(new Browser(), new SoftAuthenticator(), roomId, link)).body, how).toEqual({ error: 'invite_unavailable' })
    }
    expect((await join(new Browser(), new SoftAuthenticator(), roomId, kept)).status).toBe(200)
  })

  it('an admin cannot suspend themselves', async () => {
    const { owner, roomId, ownerId } = await room()
    const reply = await admin(owner, roomId, 'members/suspend', { userId: ownerId })
    expect(reply.status).toBe(403)
    expect(reply.body).toEqual({ error: 'forbidden' })
  })
})

describe('the admin actions', () => {
  it('are closed to visitors, to members, and to an admin who authenticated long ago', async () => {
    const start = Date.UTC(2027, 0, 1)
    vi.useFakeTimers({
      now: start,
      toFake: ['Date'],
    })
    const { owner, authenticator, roomId } = await room()
    const member = await addMember(owner, roomId)
    const target = await addMember(owner, roomId)
    const passId = (await adminState(owner, roomId)).body.members[2]!.passes[0]!.id
    const actions: [string, unknown][] = [
      [
        'members/rename',
        { userId: target.userId, name: OTHER_NAME },
      ],
      [
        'members/suspend',
        { userId: target.userId },
      ],
      [
        'members/role',
        { userId: target.userId, admin: true },
      ],
      [
        'invites/revoke',
        { userId: target.userId },
      ],
      [
        'passes/revoke',
        { userId: target.userId, passId },
      ],
      [
        'joining',
        { paused: true },
      ],
    ]

    for (const [action, body] of actions) {
      const visitor = await admin(new Browser(), roomId, action, body)
      expect(visitor.status, action).toBe(401)
      expect(visitor.body).toEqual({ error: 'not_entered' })
      const plain = await admin(member.browser, roomId, action, body)
      expect(plain.status, action).toBe(403)
      expect(plain.body).toEqual({ error: 'forbidden' })
      const crossSite = await owner.post<ApiErrorBody>(`${roomOrigin(roomId)}/api/room/admin/${action}`, body, { Origin: 'http://w3e5r7t9.app.localhost' })
      expect(crossSite.status, action).toBe(403)
      expect(crossSite.body).toEqual({ error: 'bad_origin' })
    }

    vi.setSystemTime(start + 10 * MINUTE)
    for (const [action, body] of actions) {
      const stale = await admin(owner, roomId, action, body)
      expect(stale.status, action).toBe(403)
      expect(stale.body).toEqual({ error: 'auth_required' })
    }
    expect((await enter(owner, authenticator, roomId)).status).toBe(200)
    const state = (await adminState(owner, roomId)).body
    expect(state.joiningPaused).toBe(false)
    expect(state.members[2]).toMatchObject({ name: SEALED_NAME, status: 'active', admin: false })
    expect(state.members[2]!.passes).toHaveLength(1)
  })

  it('refuse malformed input', async () => {
    const { owner, roomId, ownerId } = await room()
    for (const [action, body] of [
      ['members/suspend', {}],
      [
        'members/suspend',
        { userId: 7 },
      ],
      [
        'members/suspend',
        {
          userId: newUserId(),
        },
      ],
      [
        'members/role',
        { userId: ownerId },
      ],
      [
        'members/role',
        { userId: ownerId, admin: 'yes' },
      ],
      [
        'invites/revoke',
        {
          userId: newUserId(),
        },
      ],
      [
        'passes/revoke',
        { userId: ownerId },
      ],
      [
        'passes/revoke',
        { userId: ownerId, passId: '1' },
      ],
      [
        'passes/revoke',
        { userId: ownerId, passId: 1.5 },
      ],
      [
        'passes/revoke',
        {
          userId: newUserId(),
          passId: 1,
        },
      ],
      ['joining', {}],
      [
        'joining',
        { paused: 1 },
      ],
    ] as const) {
      const reply = await admin(owner, roomId, action, body)
      expect(reply.status, `${action} ${JSON.stringify(body)}`).toBe(400)
      expect(reply.body).toEqual({ error: 'bad_request' })
    }
  })
})

describe('a member\'s own entry passes', () => {
  it('are listed with the device and can be revoked one by one', async () => {
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    const laptop = new Browser()
    laptop.userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15'
    await enter(laptop, member.authenticator, roomId)

    const listed = await passes(member.browser, roomId)
    expect(listed.status).toBe(200)
    expect(listed.body.passes.map(pass => [pass.device, pass.current])).toEqual([
      ['macos/safari', false],
      ['ios/safari', true],
    ])
    expect((await passes(new Browser(), roomId)).body).toEqual({ error: 'not_entered' })

    const ownerPass = (await passes(owner, roomId)).body.passes[0]!.id
    expect((await revokePass(member.browser, roomId, ownerPass)).body.passes).toHaveLength(2)
    expect((await owner.site(roomId)).body).toMatchObject({
      session: { admin: true },
    })
    for (const passId of [undefined, 'x', 0, -1, 1.5])
      expect((await revokePass(member.browser, roomId, passId)).status).toBe(400)

    const other = await revokePass(member.browser, roomId, listed.body.passes[0]!.id)
    expect(other.body.passes.map(pass => pass.device)).toEqual(['ios/safari'])
    expect(other.setCookie).toEqual([])
    expect((await laptop.site(roomId)).body).toMatchObject({ session: null })

    const current = await revokePass(member.browser, roomId, listed.body.passes[1]!.id)
    expect(current.status).toBe(200)
    expect(current.body.passes).toEqual([])
    expect(current.setCookie[0]).toMatch(/^__Host-pass=; Max-Age=0; Path=\/; Secure/)
    expect((await member.browser.site(roomId)).body).toMatchObject({ session: null })
    expect((await enter(member.browser, member.authenticator, roomId)).status).toBe(200)
  })
})

describe('leaving', () => {
  it('a member leaves after a fresh passkey confirmation and is suspended', async () => {
    const start = Date.UTC(2027, 0, 1)
    vi.useFakeTimers({
      now: start,
      toFake: ['Date'],
    })
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    expect((await leave(new Browser(), roomId)).body).toEqual({ error: 'not_entered' })

    vi.setSystemTime(start + 10 * MINUTE)
    const stale = await leave(member.browser, roomId)
    expect(stale.status).toBe(403)
    expect(stale.body).toEqual({ error: 'auth_required' })
    expect((await enter(member.browser, member.authenticator, roomId)).status).toBe(200)

    const left = await leave(member.browser, roomId)
    expect(left.status).toBe(200)
    expect(left.setCookie[0]).toMatch(/^__Host-pass=; Max-Age=0/)
    expect((await member.browser.site(roomId)).body).toMatchObject({ session: null })
    expect((await enter(new Browser(), member.authenticator, roomId)).body).toEqual({ error: 'unknown_credential' })
    expect((await owner.site(roomId)).body).toMatchObject({
      session: { admin: true },
    })
    await runInDurableObject(exports.Room.getByName(roomId), (_, state) => {
      expect(state.storage.sql.exec('SELECT status, admin FROM users WHERE id = ?', member.userId).one()).toEqual({ status: 'suspended', admin: 0 })
    })
  })

  it('the last admin cannot leave, and can after making someone else an admin', async () => {
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    const alone = await leave(owner, roomId)
    expect(alone.status).toBe(409)
    expect(alone.body).toEqual({ error: 'last_admin' })
    expect((await owner.site(roomId)).body).toMatchObject({
      session: { admin: true },
    })

    await admin(owner, roomId, 'members/role', { userId: member.userId, admin: true })
    expect((await leave(owner, roomId)).status).toBe(200)
    expect((await adminState(member.browser, roomId)).body.members.map(row => [row.status, row.admin])).toEqual([
      ['suspended', false],
      ['active', true],
    ])
    expect((await leave(member.browser, roomId)).body).toEqual({ error: 'last_admin' })
  })
})
