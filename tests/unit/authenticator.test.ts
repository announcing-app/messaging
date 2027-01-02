import { describe, expect, it } from 'vitest'
import { randomBytes, SoftAuthenticator, toBase64Url } from '../support/authenticator/core/index.ts'

const origin = 'http://k7m2p9xq.app.localhost:4173'
const rpId = 'app.localhost'
const salt = toBase64Url(randomBytes(32))

function challenge(): string {
  return toBase64Url(randomBytes(32))
}

function creation(userId = 'dXNlci0x', extra: Record<string, unknown> = {}) {
  return {
    rp: { id: rpId, name: 'Room' },
    user: { id: userId, name: 'Room', displayName: 'Room' },
    challenge: challenge(),
    pubKeyCredParams: [
      { type: 'public-key' as const, alg: -7 },
    ],
    ...extra,
  }
}

function prfOf(response: { clientExtensionResults: unknown }) {
  return (response.clientExtensionResults as { prf?: { enabled?: boolean, results?: { first: string } } }).prf
}

describe('soft authenticator', () => {
  it('replaces the credential when the same user registers again', async () => {
    const authenticator = new SoftAuthenticator()
    const first = await authenticator.create(origin, creation())
    const second = await authenticator.create(origin, creation())
    expect(second.id).not.toBe(first.id)
    expect(authenticator.credentials().map(c => c.id)).toEqual([second.id])
  })

  it('keeps separate credentials for separate users', async () => {
    const authenticator = new SoftAuthenticator()
    await authenticator.create(origin, creation('dXNlci0x'))
    await authenticator.create(origin, creation('dXNlci0y'))
    expect(authenticator.credentials()).toHaveLength(2)
  })

  it('refuses to create when an excluded credential is already stored', async () => {
    const authenticator = new SoftAuthenticator()
    const first = await authenticator.create(origin, creation())
    const options = creation('dXNlci0x', {
      excludeCredentials: [
        { type: 'public-key', id: first.id },
      ],
    })
    await expect(authenticator.create(origin, options)).rejects.toMatchObject({ name: 'InvalidStateError' })
    expect(authenticator.credentials()).toHaveLength(1)
  })

  it('creates on a different authenticator despite the exclude list', async () => {
    const phone = new SoftAuthenticator()
    const laptop = new SoftAuthenticator()
    const first = await phone.create(origin, creation())
    const options = creation('dXNlci0x', {
      excludeCredentials: [
        { type: 'public-key', id: first.id },
      ],
    })
    await expect(laptop.create(origin, options)).resolves.toBeDefined()
  })

  it('has nothing to offer on an authenticator that never registered', async () => {
    const phone = new SoftAuthenticator()
    await phone.create(origin, creation())
    const laptop = new SoftAuthenticator()
    await expect(laptop.get(origin, {
      rpId,
      challenge: challenge(),
    })).rejects.toMatchObject({ name: 'NotAllowedError' })
  })

  it('says whether it could answer a request without using a credential', async () => {
    const authenticator = new SoftAuthenticator()
    const request = {
      rpId,
      challenge: challenge(),
    }
    expect(authenticator.canAnswer(origin, request)).toBe(false)
    const created = await authenticator.create(origin, creation())
    expect(authenticator.canAnswer(origin, request)).toBe(true)
    expect(authenticator.canAnswer(origin, {
      ...request,
      allowCredentials: [
        { type: 'public-key', id: created.id },
      ],
    })).toBe(true)
    expect(authenticator.canAnswer(origin, {
      ...request,
      allowCredentials: [
        {
          type: 'public-key',
          id: toBase64Url(randomBytes(32)),
        },
      ],
    })).toBe(false)
    expect(authenticator.operations).toEqual(['create'])
  })

  it('honors the allow list', async () => {
    const authenticator = new SoftAuthenticator()
    const a = await authenticator.create(origin, creation('dXNlci0x'))
    const b = await authenticator.create(origin, creation('dXNlci0y'))
    const picked = await authenticator.get(origin, {
      rpId,
      challenge: challenge(),
      allowCredentials: [
        { type: 'public-key', id: a.id },
      ],
    })
    expect(picked.id).toBe(a.id)
    await expect(authenticator.get(origin, {
      rpId,
      challenge: challenge(),
      allowCredentials: [
        {
          type: 'public-key',
          id: toBase64Url(randomBytes(32)),
        },
      ],
    })).rejects.toMatchObject({ name: 'NotAllowedError' })
    expect(b.id).not.toBe(a.id)
  })

  it('offers the newest credential first and lets the test choose another', async () => {
    const authenticator = new SoftAuthenticator()
    const a = await authenticator.create(origin, creation('dXNlci0x'))
    const b = await authenticator.create(origin, creation('dXNlci0y'))
    expect((await authenticator.get(origin, {
      rpId,
      challenge: challenge(),
    })).id).toBe(b.id)
    authenticator.select = candidates => candidates.find(c => c.userHandle === 'dXNlci0x')!
    const picked = await authenticator.get(origin, {
      rpId,
      challenge: challenge(),
    })
    expect(picked.id).toBe(a.id)
    expect(picked.response.userHandle).toBe('dXNlci0x')
  })

  it('stops offering a credential the user removed', async () => {
    const authenticator = new SoftAuthenticator()
    const created = await authenticator.create(origin, creation())
    expect(authenticator.remove(created.id)).toBe(true)
    await expect(authenticator.get(origin, {
      rpId,
      challenge: challenge(),
    })).rejects.toMatchObject({ name: 'NotAllowedError' })
  })

  it('removes a credential when told that the server does not know it', async () => {
    const authenticator = new SoftAuthenticator()
    const kept = await authenticator.create(origin, creation('dXNlci0x'))
    const unknown = await authenticator.create(origin, creation('dXNlci0y'))
    authenticator.signalUnknown('other.localhost', unknown.id)
    expect(authenticator.credentials()).toHaveLength(2)
    authenticator.signalUnknown(rpId, unknown.id)
    expect(authenticator.credentials().map(credential => credential.id)).toEqual([kept.id])
    expect(authenticator.signals).toEqual([unknown.id, unknown.id])
    expect(authenticator.operations).toEqual(['create', 'create'])

    const stubborn = new SoftAuthenticator({ honorsSignals: false })
    const stays = await stubborn.create(origin, creation())
    stubborn.signalUnknown(rpId, stays.id)
    expect(stubborn.credentials()).toHaveLength(1)
    expect(stubborn.signals).toEqual([stays.id])
  })

  it('removes the credentials of a user that are no longer accepted', async () => {
    const authenticator = new SoftAuthenticator()
    const other = await authenticator.create(origin, creation('dXNlci0x'))
    const member = await authenticator.create(origin, creation('dXNlci0y'))
    authenticator.signalAllAccepted('other.localhost', 'dXNlci0y', [])
    authenticator.signalAllAccepted(rpId, 'dXNlci0y', [member.id])
    expect(authenticator.credentials()).toHaveLength(2)
    authenticator.signalAllAccepted(rpId, 'dXNlci0y', [])
    expect(authenticator.credentials().map(credential => credential.id)).toEqual([other.id])
    expect(authenticator.signals).toEqual([member.id])
  })

  it('takes a new name for the credentials of a user', async () => {
    const authenticator = new SoftAuthenticator()
    await authenticator.create(origin, creation('dXNlci0x'))
    await authenticator.create(origin, creation('dXNlci0y'))
    authenticator.signalUserDetails('other.localhost', 'dXNlci0y', 'Elsewhere', 'Elsewhere')
    authenticator.signalUserDetails(rpId, 'dXNlci0y', 'Lunch', 'Lunch club')
    const [first, second] = authenticator.credentials()
    expect(first!.userName).not.toBe('Lunch')
    expect(second).toMatchObject({ userName: 'Lunch', userDisplayName: 'Lunch club' })
  })

  it('fails once when the user cancels', async () => {
    const authenticator = new SoftAuthenticator()
    authenticator.failNext()
    await expect(authenticator.create(origin, creation())).rejects.toMatchObject({ name: 'NotAllowedError' })
    await expect(authenticator.create(origin, creation())).resolves.toBeDefined()
  })

  it('can fail the next use of one operation and records what succeeded', async () => {
    const authenticator = new SoftAuthenticator()
    authenticator.failNext('NotAllowedError', 'get')
    await authenticator.create(origin, creation())
    await expect(authenticator.get(origin, {
      rpId,
      challenge: challenge(),
    })).rejects.toMatchObject({ name: 'NotAllowedError' })
    await authenticator.get(origin, {
      rpId,
      challenge: challenge(),
    })
    expect(authenticator.operations).toEqual(['create', 'get'])
  })

  it('rejects a relying party that the origin may not claim', async () => {
    const authenticator = new SoftAuthenticator()
    await expect(authenticator.create('http://app.localhost.evil.test', creation())).rejects.toMatchObject({ name: 'SecurityError' })
    await expect(authenticator.get('http://evilapp.localhost', {
      rpId,
      challenge: challenge(),
    })).rejects.toMatchObject({ name: 'SecurityError' })
  })

  it('works from the base domain and from any room subdomain', async () => {
    const authenticator = new SoftAuthenticator()
    const created = await authenticator.create(origin, creation())
    for (const from of ['http://app.localhost:4173', 'http://other999.app.localhost:4173']) {
      const assertion = await authenticator.get(from, {
        rpId,
        challenge: challenge(),
      })
      expect(assertion.id, from).toBe(created.id)
    }
  })
})

describe('soft authenticator PRF', () => {
  const extensions = {
    prf: {
      eval: { first: salt },
    },
  }

  it('returns a value at creation and the same value at every authentication', async () => {
    const authenticator = new SoftAuthenticator()
    const created = await authenticator.create(origin, creation('dXNlci0x', { extensions }))
    const atCreation = prfOf(created)
    expect(atCreation?.enabled).toBe(true)
    expect(atCreation?.results?.first).toMatch(/^[\w-]{43}$/)
    for (let i = 0; i < 2; i++) {
      const assertion = await authenticator.get(origin, {
        rpId,
        challenge: challenge(),
        extensions,
      })
      expect(prfOf(assertion)?.results?.first).toBe(atCreation?.results?.first)
    }
  })

  it('gives different values for different inputs and different credentials', async () => {
    const authenticator = new SoftAuthenticator()
    await authenticator.create(origin, creation('dXNlci0x'))
    const one = await authenticator.get(origin, {
      rpId,
      challenge: challenge(),
      extensions,
    })
    const otherSalt = {
      prf: {
        eval: {
          first: toBase64Url(randomBytes(32)),
        },
      },
    }
    const two = await authenticator.get(origin, {
      rpId,
      challenge: challenge(),
      extensions: otherSalt,
    })
    expect(prfOf(two)?.results?.first).not.toBe(prfOf(one)?.results?.first)

    await authenticator.create(origin, creation('dXNlci0x'))
    const three = await authenticator.get(origin, {
      rpId,
      challenge: challenge(),
      extensions,
    })
    expect(prfOf(three)?.results?.first).not.toBe(prfOf(one)?.results?.first)
  })

  it('uses the per-credential input when one is given', async () => {
    const authenticator = new SoftAuthenticator()
    const created = await authenticator.create(origin, creation('dXNlci0x', { extensions }))
    const assertion = await authenticator.get(origin, {
      rpId,
      challenge: challenge(),
      extensions: {
        prf: {
          evalByCredential: {
            [created.id]: { first: salt },
          },
        },
      },
    })
    expect(prfOf(assertion)?.results?.first).toBe(prfOf(created)?.results?.first)
  })

  it('withholds the value at creation when the store only answers at authentication', async () => {
    const authenticator = new SoftAuthenticator({ prf: 'get-only' })
    const created = await authenticator.create(origin, creation('dXNlci0x', { extensions }))
    expect(prfOf(created)).toEqual({ enabled: true })
    const assertion = await authenticator.get(origin, {
      rpId,
      challenge: challenge(),
      extensions,
    })
    expect(prfOf(assertion)?.results?.first).toMatch(/^[\w-]{43}$/)
  })

  it('reports PRF as unavailable', async () => {
    const authenticator = new SoftAuthenticator({ prf: 'none' })
    const created = await authenticator.create(origin, creation('dXNlci0x', { extensions }))
    expect(prfOf(created)).toEqual({ enabled: false })
    const assertion = await authenticator.get(origin, {
      rpId,
      challenge: challenge(),
      extensions,
    })
    expect(prfOf(assertion)).toEqual({})
  })

  it('says nothing about PRF at all', async () => {
    const authenticator = new SoftAuthenticator({ prf: 'absent' })
    const created = await authenticator.create(origin, creation('dXNlci0x', { extensions }))
    expect(created.clientExtensionResults).toEqual({})
    const assertion = await authenticator.get(origin, {
      rpId,
      challenge: challenge(),
      extensions,
    })
    expect(assertion.clientExtensionResults).toEqual({})
  })
})
