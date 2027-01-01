import type { WebAuthnCredential } from '@simplewebauthn/server'
import { describe, expect, it } from 'vitest'
import { newChallenge, verifyAuthentication, verifyRegistration } from '../../src/worker/webauthn.ts'
import { fromBase64Url, SoftAuthenticator, toBase64Url } from '../support/authenticator/core/index.ts'

const rp = { id: 'app.localhost', origin: 'http://k7m2p9xq.app.localhost' }
const user = { id: 'dXNlci0x', name: 'Room', displayName: 'Room' }

function creationOptions(challenge: string) {
  return {
    rp: { id: rp.id, name: 'Room' },
    user,
    challenge,
    pubKeyCredParams: [
      { type: 'public-key' as const, alg: -7 },
    ],
  }
}

async function register(authenticator: SoftAuthenticator): Promise<WebAuthnCredential> {
  const challenge = newChallenge()
  const response = await authenticator.create(rp.origin, creationOptions(challenge))
  const info = await verifyRegistration(rp, challenge, response)
  return info.credential
}

describe('webauthn verification', () => {
  it('accepts a registration and a later authentication', async () => {
    const authenticator = new SoftAuthenticator()
    const challenge = newChallenge()
    const registration = await authenticator.create(rp.origin, creationOptions(challenge))
    const info = await verifyRegistration(rp, challenge, registration)
    expect(info.userVerified).toBe(true)
    expect(info.credentialDeviceType).toBe('multiDevice')
    expect(info.credentialBackedUp).toBe(true)
    expect(info.credential.id).toBe(registration.id)

    const next = newChallenge()
    const assertion = await authenticator.get(rp.origin, { rpId: rp.id, challenge: next })
    const result = await verifyAuthentication(rp, next, info.credential, assertion)
    expect(result.credentialID).toBe(registration.id)
    expect(result.userVerified).toBe(true)
    expect(assertion.response.userHandle).toBe(user.id)
  })

  it('rejects a registration answering a different challenge', async () => {
    const authenticator = new SoftAuthenticator()
    const response = await authenticator.create(rp.origin, creationOptions(newChallenge()))
    await expect(verifyRegistration(rp, newChallenge(), response)).rejects.toThrow()
  })

  it('rejects a registration made on another origin', async () => {
    const authenticator = new SoftAuthenticator()
    const challenge = newChallenge()
    const response = await authenticator.create('http://other999.app.localhost', creationOptions(challenge))
    await expect(verifyRegistration(rp, challenge, response)).rejects.toThrow()
  })

  it('rejects an assertion signed by a different credential', async () => {
    const credential = await register(new SoftAuthenticator())
    const other = new SoftAuthenticator()
    await register(other)
    const challenge = newChallenge()
    const assertion = await other.get(rp.origin, { rpId: rp.id, challenge })
    await expect(verifyAuthentication(rp, challenge, credential, assertion)).rejects.toThrow()
  })

  it('rejects an assertion answering a different challenge', async () => {
    const authenticator = new SoftAuthenticator()
    const credential = await register(authenticator)
    const assertion = await authenticator.get(rp.origin, {
      rpId: rp.id,
      challenge: newChallenge(),
    })
    await expect(verifyAuthentication(rp, newChallenge(), credential, assertion)).rejects.toThrow()
  })

  it('rejects an assertion whose authenticator data was altered', async () => {
    const authenticator = new SoftAuthenticator()
    const credential = await register(authenticator)
    const challenge = newChallenge()
    const assertion = await authenticator.get(rp.origin, { rpId: rp.id, challenge })
    const data = fromBase64Url(assertion.response.authenticatorData)
    data[data.length - 1]! ^= 1
    const tampered = {
      ...assertion,
      response: {
        ...assertion.response,
        authenticatorData: toBase64Url(data),
      },
    }
    await expect(verifyAuthentication(rp, challenge, credential, tampered)).rejects.toThrow()
  })
})
