import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import type { WrappedKey } from '../shared/api.ts'
import type { SavePushRequest } from '../shared/push.ts'
import { MASTER_KEY_VERSION, WRAPPED_KEY_PATTERN } from '../shared/api.ts'
import { fromBase64Url } from '../shared/base64url.ts'
import { SEALED_OVERHEAD } from '../shared/images.ts'
import { isPushEndpoint, PUSH_AUTH_PATTERN, PUSH_FALLBACK_MAX_LENGTH, PUSH_P256DH_PATTERN } from '../shared/push.ts'

const BASE64URL = /^[\w-]+$/
const TOKEN = /^[\w-]{43}$/
const TRANSPORTS = new Set([
  'ble',
  'cable',
  'hybrid',
  'internal',
  'nfc',
  'smart-card',
  'usb',
])

type Json = Record<string, unknown>

export function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function encoded(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength && BASE64URL.test(value)
}

export function parseToken(value: unknown): string | undefined {
  return typeof value === 'string' && TOKEN.test(value)
    ? value
    : undefined
}

export function parseSealed(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === 'string' && pattern.test(value)
    ? value
    : undefined
}

export async function parseSealedBytes(value: unknown, maxSize: number): Promise<ArrayBuffer | undefined> {
  if (!(value instanceof Blob) || value.size <= SEALED_OVERHEAD || value.size > maxSize)
    return undefined
  const data = await value.arrayBuffer()
  return new Uint8Array(data)[0] === MASTER_KEY_VERSION
    ? data
    : undefined
}

export async function parsePush(value: Json, hosts: readonly string[]): Promise<SavePushRequest | undefined> {
  const { endpoint, p256dh, auth, fallback } = value
  if (!isPushEndpoint(endpoint, hosts))
    return undefined
  if (typeof p256dh !== 'string' || !PUSH_P256DH_PATTERN.test(p256dh) || typeof auth !== 'string' || !PUSH_AUTH_PATTERN.test(auth))
    return undefined
  if (typeof fallback !== 'string' || fallback.length === 0 || fallback.length > PUSH_FALLBACK_MAX_LENGTH)
    return undefined
  try {
    await crypto.subtle.importKey('raw', fromBase64Url(p256dh), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  }
  catch {
    return undefined
  }
  return {
    endpoint,
    p256dh,
    auth,
    fallback,
  }
}

export function parseWrappedKey(value: unknown): WrappedKey | undefined {
  if (!isObject(value) || value.keyVersion !== MASTER_KEY_VERSION)
    return undefined
  if (typeof value.data !== 'string' || !WRAPPED_KEY_PATTERN.test(value.data))
    return undefined
  return { keyVersion: value.keyVersion, data: value.data }
}

function parseTransports(value: unknown): string[] {
  if (!Array.isArray(value))
    return []
  return value.filter((item): item is string => typeof item === 'string' && TRANSPORTS.has(item))
}

export function parseRegistration(value: unknown): RegistrationResponseJSON | undefined {
  if (!isObject(value) || !isObject(value.response))
    return undefined
  const { id, response } = value
  if (!encoded(id, 1400) || value.type !== 'public-key')
    return undefined
  if (!encoded(response.clientDataJSON, 4000) || !encoded(response.attestationObject, 16000))
    return undefined
  return {
    id,
    rawId: id,
    type: 'public-key',
    response: {
      clientDataJSON: response.clientDataJSON,
      attestationObject: response.attestationObject,
      transports: parseTransports(response.transports),
    },
    clientExtensionResults: {},
  }
}

export function parseAuthentication(value: unknown): AuthenticationResponseJSON | undefined {
  if (!isObject(value) || !isObject(value.response))
    return undefined
  const { id, response } = value
  if (!encoded(id, 1400) || value.type !== 'public-key')
    return undefined
  if (!encoded(response.clientDataJSON, 4000) || !encoded(response.authenticatorData, 4000) || !encoded(response.signature, 2000))
    return undefined
  if (response.userHandle !== undefined && !encoded(response.userHandle, 100))
    return undefined
  return {
    id,
    rawId: id,
    type: 'public-key',
    response: {
      clientDataJSON: response.clientDataJSON,
      authenticatorData: response.authenticatorData,
      signature: response.signature,
      userHandle: response.userHandle,
    },
    clientExtensionResults: {},
  }
}
