import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import type { WrappedKey } from '../shared/api.ts'
import { MASTER_KEY_VERSION, WRAPPED_KEY_PATTERN } from '../shared/api.ts'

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
