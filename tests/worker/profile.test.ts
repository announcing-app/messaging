import type { ApiErrorBody, IconResponse, ProfileResponse } from '../../src/shared/api.ts'
import { describe, expect, it } from 'vitest'
import { newUserId } from '../../src/shared/handle.ts'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import {
  addMember,
  admin,
  adminState,
  Browser,
  connect,
  openRoom,
  roomOrigin,
  setPassphrase,
} from './support/client.ts'

const NAME = 'n'.repeat(254)
const OTHER_NAME = 'm'.repeat(254)
const ICON = 'i'.repeat(21884)
const OTHER_ICON = 'j'.repeat(21884)

async function room() {
  const owner = new Browser()
  const { roomId } = await openRoom(owner, new SoftAuthenticator())
  expect((await setPassphrase(owner, roomId)).status).toBe(200)
  const ownerId = (await adminState(owner, roomId)).body.userId
  const member = await addMember(owner, roomId)
  const origin = roomOrigin(roomId)
  return {
    owner,
    ownerId,
    member,
    roomId,
    save: (browser: Browser, body: unknown) => browser.post<ApiErrorBody>(`${origin}/api/room/profile`, body),
    own: (browser: Browser) => browser.get<ProfileResponse & ApiErrorBody>(`${origin}/api/room/profile`),
    icon: (browser: Browser, userId: string) => browser.get<IconResponse & ApiErrorBody>(`${origin}/api/room/icons/${userId}`),
  }
}

describe('a profile', () => {
  it('is set by the member, and everyone connected is told', async () => {
    const { owner, ownerId, member, roomId, save, own, icon } = await room()
    const a = await connect(owner, roomId)
    const b = await connect(member.browser, roomId)
    await a.expect('hello')
    await b.expect('hello')
    const entry = async () => {
      const [frame] = await Promise.all([
        a.expect('members'),
        b.expect('members'),
      ])
      return frame.members.map(({ userId, displayName, icon }) => ({ userId, displayName, icon }))
    }

    expect(await own(member.browser)).toMatchObject({
      status: 200,
      body: { displayName: null, icon: null },
    })
    expect((await save(member.browser, { displayName: NAME })).status).toBe(200)
    expect(await entry()).toEqual([
      { userId: ownerId, displayName: null, icon: null },
      { userId: member.userId, displayName: NAME, icon: null },
    ])

    expect((await save(member.browser, { icon: ICON })).status).toBe(200)
    expect(await entry()).toEqual([
      { userId: ownerId, displayName: null, icon: null },
      { userId: member.userId, displayName: NAME, icon: 1 },
    ])
    expect(await icon(owner, member.userId)).toMatchObject({
      status: 200,
      body: { version: 1, icon: ICON },
    })
    expect(await own(member.browser)).toMatchObject({
      status: 200,
      body: { displayName: NAME, icon: ICON },
    })
    expect(await own(owner)).toMatchObject({
      status: 200,
      body: { displayName: null, icon: null },
    })

    expect((await save(member.browser, { displayName: OTHER_NAME, icon: OTHER_ICON })).status).toBe(200)
    expect(await entry()).toEqual([
      { userId: ownerId, displayName: null, icon: null },
      { userId: member.userId, displayName: OTHER_NAME, icon: 2 },
    ])
    expect(await icon(member.browser, member.userId)).toMatchObject({
      status: 200,
      body: { version: 2, icon: OTHER_ICON },
    })

    expect((await save(member.browser, { displayName: null, icon: null })).status).toBe(200)
    expect(await entry()).toEqual([
      { userId: ownerId, displayName: null, icon: null },
      { userId: member.userId, displayName: null, icon: null },
    ])
    expect(await icon(owner, member.userId)).toMatchObject({
      status: 404,
      body: { error: 'not_found' },
    })

    expect((await save(member.browser, { icon: ICON })).status).toBe(200)
    expect((await entry())[1]).toEqual({ userId: member.userId, displayName: null, icon: 4 })
    a.close()
    b.close()
  })

  it('takes only sealed values of the fixed sizes', async () => {
    const { owner, ownerId, member, save, own, icon } = await room()
    for (const body of [
      {},
      [],
      { displayName: 'Hana' },
      {
        displayName: NAME.slice(1),
      },
      { displayName: `${NAME}n` },
      { displayName: 7 },
      {
        icon: ICON.slice(1),
      },
      { icon: `${ICON}i` },
      { icon: NAME },
      { icon: `${ICON.slice(1)}+` },
      { displayName: NAME, icon: 'x' },
      { name: NAME },
    ]) {
      expect(await save(member.browser, body), JSON.stringify(body).slice(0, 40)).toMatchObject({
        status: 400,
        body: { error: 'bad_request' },
      })
    }
    expect(await own(member.browser)).toMatchObject({
      status: 200,
      body: { displayName: null, icon: null },
    })
    expect(await icon(owner, 'short')).toMatchObject({
      status: 400,
      body: { error: 'bad_request' },
    })
    expect(await icon(owner, 'A'.repeat(22))).toMatchObject({
      status: 404,
      body: { error: 'not_found' },
    })
    expect(await icon(owner, ownerId)).toMatchObject({
      status: 404,
      body: { error: 'not_found' },
    })
  })

  it('belongs to members who are in the room', async () => {
    const { owner, member, roomId, save, own, icon } = await room()
    expect((await save(member.browser, { displayName: NAME, icon: ICON })).status).toBe(200)

    const visitor = new Browser()
    expect(await save(visitor, { displayName: NAME })).toMatchObject({
      status: 401,
      body: { error: 'not_entered' },
    })
    expect(await own(visitor)).toMatchObject({
      status: 401,
      body: { error: 'not_entered' },
    })
    expect(await icon(visitor, member.userId)).toMatchObject({
      status: 401,
      body: { error: 'not_entered' },
    })

    expect((await admin(owner, roomId, 'members/suspend', { userId: member.userId })).status).toBe(200)
    expect(await save(member.browser, { displayName: OTHER_NAME })).toMatchObject({
      status: 401,
      body: { error: 'not_entered' },
    })
    expect(await icon(member.browser, member.userId)).toMatchObject({
      status: 401,
      body: { error: 'not_entered' },
    })
  })

  it('stays with what a member wrote when they leave, and is taken away when an admin suspends them', async () => {
    const { owner, member, roomId, save, icon } = await room()
    const other = await addMember(owner, roomId)
    for (const { browser } of [member, other])
      expect((await save(browser, { displayName: NAME, icon: ICON })).status).toBe(200)
    expect((await admin(owner, roomId, 'members/suspend', { userId: member.userId })).status).toBe(200)
    expect((await other.browser.post(`${roomOrigin(roomId)}/api/room/leave`)).status).toBe(200)

    expect(await icon(owner, member.userId)).toMatchObject({
      status: 404,
      body: { error: 'not_found' },
    })
    expect(await icon(owner, other.userId)).toMatchObject({
      status: 200,
      body: { version: 1, icon: ICON },
    })
    expect((await adminState(owner, roomId)).body.members).toMatchObject([
      { displayName: null, icon: false },
      { displayName: null, icon: false },
      { displayName: NAME, icon: true },
    ])
    const socket = await connect(owner, roomId)
    const { members } = await socket.expect('hello')
    expect(members).toMatchObject([
      {},
      {
        userId: member.userId,
        displayName: null,
        icon: null,
        status: 'suspended',
      },
      {
        userId: other.userId,
        displayName: NAME,
        icon: 1,
        status: 'suspended',
      },
    ])
    expect(await admin(owner, roomId, 'members/clear', { userId: other.userId })).toMatchObject({
      status: 200,
      body: {
        members: [
          {},
          {},
          { displayName: null, icon: false },
        ],
      },
    })
    expect((await socket.expect('members')).members[2]).toMatchObject({ displayName: null, icon: null })
    socket.close()
    expect((await admin(owner, roomId, 'members/clear', {
      userId: newUserId(),
    })).status).toBe(400)
  })
})
