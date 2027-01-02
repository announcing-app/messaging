import { describe, expect, it, vi } from 'vitest'
import { importMasterKey } from '../../src/client/crypto/master.ts'
import { sealDisplayName } from '../../src/client/crypto/profile.ts'
import { sealText } from '../../src/client/crypto/sealed.ts'
import { fullName, openNames, shownNames } from '../../src/client/lib/names.ts'

vi.mock('../../src/client/paraglide/messages.js', () => ({
  m: {
    member_unnamed: () => 'No username',
  },
}))

describe('the names of members', () => {
  const both = (username?: string, displayName?: string) => {
    const names = { username, displayName }
    return [
      shownNames(names),
      fullName(names),
    ]
  }

  it('are what an admin gave them, or what they chose together with that', () => {
    expect(both('Hana')).toEqual([
      { name: 'Hana', username: undefined },
      'Hana',
    ])
    expect(both('Hana', 'Hana')).toEqual([
      { name: 'Hana', username: undefined },
      'Hana',
    ])
    expect(both('Hana', 'Flower')).toEqual([
      { name: 'Flower', username: 'Hana' },
      'Flower (Hana)',
    ])
    expect(both()).toEqual([undefined, undefined])
  })

  it('never let a member pass for somebody else', () => {
    for (const name of [
      'Alice',
      'alice',
      'Alice\uFE0F',
      'Alice\u3164',
      '\u0410lice',
      'Alice (Alice Smith)',
    ]) {
      expect(both('Mallory', name), name).toEqual([
        { name, username: 'Mallory' },
        `${name} (Mallory)`,
      ])
      expect(both(undefined, name), name).toEqual([
        { name, username: 'No username' },
        `${name} (No username)`,
      ])
    }
  })

  it('are refused when they would not have been accepted in the first place', async () => {
    const key = await importMasterKey(Uint8Array.from({ length: 32 }, (_, i) => i))
    const roomId = 'k7m2p9xq'
    const userId = 'AAECAwQFBgcICQoLDA0ODw'
    const opened = async (username: string, displayName: string) => await openNames(key, roomId, {
      userId,
      name: await sealText(key, { purpose: 'username', roomId, id: userId }, username),
      displayName: await sealDisplayName(key, { roomId, userId }, displayName),
    })
    expect(await opened('Hana', 'Hanako')).toEqual({ username: 'Hana', displayName: 'Hanako' })
    expect(await opened('Hana', 'New \u{1FBFF}')).toEqual({ username: 'Hana', displayName: 'New \u{1FBFF}' })
    for (const name of [
      'two\nlines',
      ' spaced',
      '\u202Eevil',
      '\u2800\u3164',
      'x'.repeat(41),
    ])
      expect(await opened('Hana', name), JSON.stringify(name)).toEqual({ username: 'Hana', displayName: undefined })
  })
})
