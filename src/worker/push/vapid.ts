import { toBase64Url, utf8 } from '../../shared/base64url.ts'

const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' }
const LIFETIME = 12 * 60 * 60 * 1000

export interface VapidKeys {
  publicKey: string
  privateKey: ArrayBuffer
}

export async function newVapidKeys(): Promise<VapidKeys> {
  const pair = await crypto.subtle.generateKey(ECDSA, true, ['sign', 'verify']) as CryptoKeyPair
  return {
    publicKey: toBase64Url(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer),
    privateKey: await crypto.subtle.exportKey('pkcs8', pair.privateKey) as ArrayBuffer,
  }
}

function encodeJson(value: unknown): string {
  return toBase64Url(utf8(JSON.stringify(value)))
}

export async function vapidHeader(keys: VapidKeys, subject: string, audience: string, now: number): Promise<string> {
  const content = `${encodeJson({ typ: 'JWT', alg: 'ES256' })}.${encodeJson({
    aud: audience,
    exp: Math.floor((now + LIFETIME) / 1000),
    sub: subject,
  })}`
  const key = await crypto.subtle.importKey('pkcs8', keys.privateKey, ECDSA, false, ['sign'])
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(content))
  return `vapid t=${content}.${toBase64Url(signature)}, k=${keys.publicKey}`
}
