import type { PageAuthentication, PageFailure, PageRegistration } from './support/webauthn.ts'
import { newChallenge, verifyAuthentication, verifyRegistration } from '../../src/worker/webauthn.ts'
import { randomBytes, SoftAuthenticator, toBase64Url } from '../support/authenticator/core/index.ts'
import { expect, test } from './support/fixtures.ts'
import { site } from './support/site.ts'
import { createInPage, getInPage } from './support/webauthn.ts'

const room = site.room('k7m2p9xq')
const rp = { id: site.rpId, origin: room }
const salt = toBase64Url(randomBytes(32))
const extensions = {
  prf: {
    eval: { first: salt },
  },
}

function creation(challenge: string, extra: Record<string, unknown> = {}) {
  return {
    rp: { id: site.rpId, name: 'Test room' },
    user: {
      id: toBase64Url(randomBytes(16)),
      name: 'Test room',
      displayName: 'Test room',
    },
    challenge,
    pubKeyCredParams: [
      { type: 'public-key' as const, alg: -7 },
    ],
    authenticatorSelection: { residentKey: 'required' as const, userVerification: 'required' as const },
    extensions,
    ...extra,
  }
}

function request(challenge: string) {
  return {
    rpId: site.rpId,
    challenge,
    userVerification: 'required' as const,
    extensions,
  }
}

function succeeded<T extends PageRegistration | PageAuthentication>(result: T | PageFailure): T {
  expect(result, JSON.stringify(result)).not.toHaveProperty('error')
  return result as T
}

test.describe('passkeys through the soft authenticator', () => {
  test('a passkey made in a room passes server verification and returns a stable PRF value', async ({ device }) => {
    const { page } = await device()
    await page.goto(room)

    const challenge = newChallenge()
    const registration = succeeded(await createInPage(page, creation(challenge)))
    expect(registration.isCredential).toBe(true)
    expect(registration.isAttestation).toBe(true)
    const info = await verifyRegistration(rp, challenge, registration.json)
    expect(info.userVerified).toBe(true)
    expect(registration.prf.enabled).toBe(true)
    expect(registration.prf.first).toMatch(/^[\w-]{43}$/)

    const next = newChallenge()
    const authentication = succeeded(await getInPage(page, request(next)))
    expect(authentication.isCredential).toBe(true)
    expect(authentication.isAssertion).toBe(true)
    const result = await verifyAuthentication(rp, next, info.credential, authentication.json)
    expect(result.credentialID).toBe(registration.json.id)
    expect(authentication.prf.first).toBe(registration.prf.first)
  })

  test('a synced device gets the same PRF value, and the base domain can use the passkey', async ({ device }) => {
    const phone = await device()
    await phone.page.goto(room)
    const challenge = newChallenge()
    const options = creation(challenge)
    const registration = succeeded(await createInPage(phone.page, options))
    const info = await verifyRegistration(rp, challenge, registration.json)

    const tablet = await device({ authenticator: phone.authenticator })
    await tablet.page.goto(room)
    const fromTablet = succeeded(await getInPage(tablet.page, request(newChallenge())))
    expect(fromTablet.prf.first).toBe(registration.prf.first)

    await tablet.page.goto(site.base)
    const next = newChallenge()
    const fromBase = succeeded(await getInPage(tablet.page, request(next)))
    await verifyAuthentication({ id: site.rpId, origin: site.base }, next, info.credential, fromBase.json)
    expect(fromBase.json.response.userHandle).toBe(options.user.id)
    expect(fromBase.prf.first).toBe(registration.prf.first)
  })

  test('a device from another ecosystem has no passkey to offer', async ({ device }) => {
    const phone = await device()
    await phone.page.goto(room)
    succeeded(await createInPage(phone.page, creation(newChallenge())))

    const laptop = await device()
    await laptop.page.goto(room)
    expect(await getInPage(laptop.page, request(newChallenge()))).toEqual({ error: 'NotAllowedError' })
  })

  test('a store that withholds PRF at creation answers at the next authentication', async ({ device }) => {
    const { page } = await device({
      authenticator: { prf: 'get-only' },
    })
    await page.goto(room)
    const registration = succeeded(await createInPage(page, creation(newChallenge())))
    expect(registration.prf).toEqual({ enabled: true })
    const authentication = succeeded(await getInPage(page, request(newChallenge())))
    expect(authentication.prf.first).toMatch(/^[\w-]{43}$/)
  })

  test('a store without PRF never returns a value', async ({ device }) => {
    const { page } = await device({
      authenticator: { prf: 'none' },
    })
    await page.goto(room)
    const registration = succeeded(await createInPage(page, creation(newChallenge())))
    expect(registration.prf).toEqual({ enabled: false })
    const authentication = succeeded(await getInPage(page, request(newChallenge())))
    expect(authentication.prf).toEqual({})
  })

  test('creating again in the same store is refused when the passkey is excluded', async ({ device }) => {
    const { page, authenticator } = await device()
    await page.goto(room)
    const first = succeeded(await createInPage(page, creation(newChallenge())))
    const again = creation(newChallenge(), {
      excludeCredentials: [
        { type: 'public-key', id: first.json.id },
      ],
    })
    expect(await createInPage(page, again)).toEqual({ error: 'InvalidStateError' })
    expect(authenticator.credentials()).toHaveLength(1)
  })

  test('cancelling surfaces as NotAllowedError and the next attempt works', async ({ device }) => {
    const { page, authenticator } = await device()
    await page.goto(room)
    authenticator.failNext()
    expect(await createInPage(page, creation(newChallenge()))).toEqual({ error: 'NotAllowedError' })
    succeeded(await createInPage(page, creation(newChallenge())))
  })

  test('a passkey the user deleted is gone', async ({ device }) => {
    const authenticator = new SoftAuthenticator()
    const { page } = await device({ authenticator })
    await page.goto(room)
    const registration = succeeded(await createInPage(page, creation(newChallenge())))
    authenticator.remove(registration.json.id)
    expect(await getInPage(page, request(newChallenge()))).toEqual({ error: 'NotAllowedError' })
  })
})
