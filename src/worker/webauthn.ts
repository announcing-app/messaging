import type { AuthenticationResponseJSON, RegistrationResponseJSON, WebAuthnCredential } from '@simplewebauthn/server'
import { verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server'

export interface RelyingParty {
  id: string
  origin: string
}

export function newChallenge(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

export async function verifyRegistration(rp: RelyingParty, challenge: string, response: RegistrationResponseJSON) {
  const result = await verifyRegistrationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: rp.origin,
    expectedRPID: rp.id,
    requireUserVerification: true,
  })
  if (!result.verified)
    throw new Error('Registration response was not verified')
  return result.registrationInfo
}

export async function verifyAuthentication(
  rp: RelyingParty,
  challenge: string,
  credential: WebAuthnCredential,
  response: AuthenticationResponseJSON,
) {
  const result = await verifyAuthenticationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: rp.origin,
    expectedRPID: rp.id,
    credential,
    requireUserVerification: true,
  })
  if (!result.verified)
    throw new Error('Authentication response was not verified')
  return result.authenticationInfo
}
