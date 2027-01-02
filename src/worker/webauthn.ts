import type { AuthenticationResponseJSON, RegistrationResponseJSON, WebAuthnCredential } from '@simplewebauthn/server'
import { verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server'
import { decodeAttestationObject } from '@simplewebauthn/server/helpers'
import { fromBase64Url, randomToken } from '../shared/base64url.ts'

export interface RelyingParty {
  id: string
  origin: string
}

export function newChallenge(): string {
  return randomToken(32)
}

export function namesNoMaker(attestationObject: string): boolean {
  try {
    const attestation = decodeAttestationObject(fromBase64Url(attestationObject))
    const format = attestation.get('fmt')
    return format === 'none' || (format === 'packed' && attestation.get('attStmt').get('x5c') === undefined)
  }
  catch {
    return false
  }
}

export async function verifyRegistration(rp: RelyingParty, challenge: string, response: RegistrationResponseJSON) {
  if (!namesNoMaker(response.response.attestationObject))
    throw new Error('The attestation would have to be looked up')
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

export function challengeOf(clientDataJSON: string): string | undefined {
  try {
    const data: unknown = JSON.parse(new TextDecoder().decode(fromBase64Url(clientDataJSON)))
    if (typeof data === 'object' && data !== null && 'challenge' in data && typeof data.challenge === 'string')
      return data.challenge
  }
  catch {}
  return undefined
}
