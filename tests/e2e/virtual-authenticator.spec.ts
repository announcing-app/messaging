import { newChallenge, verifyAuthentication, verifyRegistration } from '../../src/worker/webauthn.ts'
import { randomBytes, toBase64Url } from '../support/authenticator/core/index.ts'
import { expect, test } from './support/fixtures.ts'
import { site } from './support/site.ts'
import { createInPage, getInPage } from './support/webauthn.ts'

test('the browser\'s own WebAuthn path works on a room subdomain', async ({ page }) => {
  const room = site.room('k7m2p9xq')
  const rp = { id: site.rpId, origin: room }
  const extensions = {
    prf: {
      eval: {
        first: toBase64Url(randomBytes(32)),
      },
    },
  }

  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      automaticPresenceSimulation: true,
    },
  })
  await page.goto(room)

  const challenge = newChallenge()
  const registration = await createInPage(page, {
    rp: { id: site.rpId, name: 'Test room' },
    user: {
      id: toBase64Url(randomBytes(16)),
      name: 'Test room',
      displayName: 'Test room',
    },
    challenge,
    pubKeyCredParams: [
      { type: 'public-key', alg: -7 },
    ],
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    extensions,
  })
  if ('error' in registration)
    throw new Error(`create failed: ${registration.error}`)
  const info = await verifyRegistration(rp, challenge, registration.json)
  expect(registration.prf.enabled).toBe(true)

  const values: (string | undefined)[] = []
  for (let i = 0; i < 2; i++) {
    const next = newChallenge()
    const authentication = await getInPage(page, {
      rpId: site.rpId,
      challenge: next,
      userVerification: 'required',
      extensions,
    })
    if ('error' in authentication)
      throw new Error(`get failed: ${authentication.error}`)
    await verifyAuthentication(rp, next, info.credential, authentication.json)
    values.push(authentication.prf.first)
  }
  expect(values[0]).toMatch(/^[\w-]{43}$/)
  expect(values[1]).toBe(values[0])
})
