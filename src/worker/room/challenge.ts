import { fromBase64Url, randomBytes, toBase64Url, utf8 } from '../../shared/base64url.ts'
import { challengeOf } from '../webauthn.ts'

export type Purpose = 'setup' | 'auth' | 'add' | 'invite'

export interface Challenge {
  text: string
  nonce: string
  expiresAt: number
}

const PURPOSES: readonly Purpose[] = ['setup', 'auth', 'add', 'invite']
const NONCE_LENGTH = 16
const PAYLOAD_LENGTH = 1 + 8 + NONCE_LENGTH
const MAC_LENGTH = 32

export function newChallengeKey(): ArrayBuffer {
  return randomBytes(32).buffer
}

async function macKey(key: ArrayBuffer): Promise<CryptoKey> {
  return await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

export async function passTokenFor(key: ArrayBuffer, proof: string[]): Promise<string> {
  return toBase64Url(await crypto.subtle.sign('HMAC', await macKey(key), utf8(`pass ${JSON.stringify(proof)}`)))
}

export async function issueChallenge(key: ArrayBuffer, purpose: Purpose, expiresAt: number): Promise<string> {
  const data = new Uint8Array(PAYLOAD_LENGTH + MAC_LENGTH)
  data[0] = PURPOSES.indexOf(purpose)
  new DataView(data.buffer).setBigUint64(1, BigInt(expiresAt))
  data.set(randomBytes(NONCE_LENGTH), 9)
  const mac = await crypto.subtle.sign('HMAC', await macKey(key), data.subarray(0, PAYLOAD_LENGTH))
  data.set(new Uint8Array(mac), PAYLOAD_LENGTH)
  return toBase64Url(data)
}

export async function readChallenge(key: ArrayBuffer, clientDataJSON: string, purpose: Purpose, now: number): Promise<Challenge | undefined> {
  const text = challengeOf(clientDataJSON)
  if (!text)
    return undefined
  let data: Uint8Array<ArrayBuffer>
  try {
    data = fromBase64Url(text)
  }
  catch {
    return undefined
  }
  if (data.length !== PAYLOAD_LENGTH + MAC_LENGTH)
    return undefined
  const payload = data.subarray(0, PAYLOAD_LENGTH)
  if (!await crypto.subtle.verify('HMAC', await macKey(key), data.subarray(PAYLOAD_LENGTH), payload))
    return undefined
  const expiresAt = Number(new DataView(data.buffer).getBigUint64(1))
  if (PURPOSES[payload[0]!] !== purpose || expiresAt <= now)
    return undefined
  return {
    text,
    nonce: toBase64Url(payload.subarray(9)),
    expiresAt,
  }
}
