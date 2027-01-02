import { describe, expect, it } from 'vitest'
import { importMasterKey } from '../../src/client/crypto/master.ts'
import { sealDisplayName } from '../../src/client/crypto/profile.ts'
import { sealText } from '../../src/client/crypto/sealed.ts'
import { fullName, namesShown, openNames } from '../../src/client/lib/names.ts'

describe('the names of members', () => {
  const shown = (members: Record<string, [string?, string?]>) => Object.fromEntries(namesShown(new Map(Object.entries(members).map(([id, [username, displayName]]) => [
    id,
    { username, displayName },
  ]))))

  it('are what each member chose, or else what an admin gave them', () => {
    expect(shown({
      a: ['Alice'],
      b: ['Bob', 'Bobby'],
      c: [],
    })).toEqual({ a: 'Alice', b: 'Bobby' })
    expect(shown({
      a: ['Alice', 'Alice'],
      b: [undefined, 'Bobby'],
    })).toEqual({ a: 'Alice', b: 'Bobby' })
  })

  it('come with the username when somebody else could be meant', () => {
    expect(shown({
      a: ['Alice'],
      b: ['Bob', 'Alice'],
    })).toEqual({ a: 'Alice', b: 'Alice (Bob)' })
    expect(shown({
      a: ['Alice', 'Ally'],
      b: ['Bob', 'Alice'],
    })).toEqual({ a: 'Ally', b: 'Alice (Bob)' })
    for (const lookalike of [
      'alice',
      'A l i c e',
      'Alice.',
      'Al\u200Bice',
      '\uFF21lice',
    ]) {
      expect(shown({
        a: ['Alice'],
        b: ['Bob', lookalike],
      }).b, lookalike).toBe(`${lookalike} (Bob)`)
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
    for (const name of [
      'two\nlines',
      ' spaced',
      '\u202Eevil',
      'x'.repeat(41),
    ])
      expect(await opened('Hana', name), JSON.stringify(name)).toEqual({ username: 'Hana', displayName: undefined })
    expect(fullName({ username: 'Hana', displayName: undefined })).toBe('Hana')
    expect(fullName({ username: undefined, displayName: 'Hanako' })).toBe('Hanako')
    expect(fullName({ username: undefined, displayName: undefined })).toBeUndefined()
  })
})
