import type { AddPasskeyOptionsResponse } from '../../src/shared/api.ts'
import { describe, expect, it } from 'vitest'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import {
  addMember,
  admin,
  Browser,
  connect,
  invite,
  openRoom,
  roomOrigin,
  setPassphrase,
} from './support/client.ts'

async function room() {
  const owner = new Browser()
  const { roomId } = await openRoom(owner, new SoftAuthenticator(), 'Luhcn')
  await setPassphrase(owner, roomId)
  const guest = await addMember(owner, roomId)
  return {
    owner,
    guest,
    roomId,
    rename: (browser: Browser, name: unknown) => admin(browser, roomId, 'name', { name }),
  }
}

describe('renaming a room', () => {
  it('reaches everybody who is in it, with a note in the conversation', async () => {
    const { owner, guest, roomId, rename } = await room()
    const socket = await connect(guest.browser, roomId)
    expect((await socket.expect('hello')).roomName).toBe('Luhcn')

    const reply = await rename(owner, '  Lunch   club ')
    expect(reply.status).toBe(200)
    expect(reply.body.roomName).toBe('Lunch club')
    await socket.expect('members')
    expect((await socket.expect('message')).message).toMatchObject({
      kind: 'renamed',
      sender: null,
      target: reply.body.userId,
      body: null,
    })
    expect(await socket.expect('room')).toEqual({ t: 'room', name: 'Lunch club' })
    expect((await (await connect(guest.browser, roomId)).expect('hello')).roomName).toBe('Lunch club')
  })

  it('shows wherever the name is used', async () => {
    const { owner, guest, roomId, rename } = await room()
    const pending = await invite(owner, roomId)
    await rename(owner, 'Dinner')
    const origin = roomOrigin(roomId)
    expect((await guest.browser.site(roomId)).body).toMatchObject({
      session: { roomName: 'Dinner' },
    })
    expect((await guest.browser.get(`${origin}/api/room/manifest`)).body).toMatchObject({ name: 'Dinner' })
    expect((await new Browser().post(`${origin}/api/room/invite/peek`, { inviteId: pending.inviteId })).body).toEqual({ roomName: 'Dinner' })
    const { options } = (await guest.browser.post<AddPasskeyOptionsResponse>(`${origin}/api/room/passkeys/options`)).body
    expect(options.user).toMatchObject({ name: 'Dinner', displayName: 'Dinner' })
  })

  it('leaves no note when the name stays the same', async () => {
    const { owner, guest, roomId, rename } = await room()
    const socket = await connect(guest.browser, roomId)
    await socket.expect('hello')
    expect((await rename(owner, 'Luhcn')).status).toBe(200)
    await socket.expect('members')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(socket.pending()).toBe(0)
  })

  it('is for admins, and for names that could be given to a new room', async () => {
    const { owner, guest, rename } = await room()
    expect(await rename(guest.browser, 'Mine')).toMatchObject({
      status: 403,
      body: { error: 'forbidden' },
    })
    expect(await rename(new Browser(), 'Mine')).toMatchObject({
      status: 401,
      body: { error: 'not_entered' },
    })
    for (const name of [
      '',
      '   ',
      'x'.repeat(41),
      'a\u202Eb',
      7,
      null,
    ])
      expect((await rename(owner, name)).status, String(name)).toBe(400)
  })
})
