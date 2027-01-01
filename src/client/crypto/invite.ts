import type { WrappedKey } from '../../shared/api.ts'
import type { KeyBinding } from './master.ts'
import { MASTER_KEY_VERSION, PASSPHRASE_MAX_LENGTH, PASSPHRASE_MIN_LENGTH } from '../../shared/api.ts'
import { fromBase64Url, randomBytes, toBase64Url, utf8 } from '../../shared/base64url.ts'
import { decryptMasterKey, encryptMasterKey } from './master.ts'

export const PASSPHRASE_ITERATIONS = 600_000

const SECRET_LENGTH = 32
const SECRET = /^[\w-]{43}$/
const ID_INFO = utf8('messaging/v1/invite-id')
const SALT_INFO = utf8('messaging/v1/invite-salt')
const VERIFIER_INFO = utf8('messaging/v1/invite-verifier')
const WRAP_INFO = utf8('messaging/v1/invite-wrap')

export interface InviteAccess {
  verifier: string
  key: CryptoKey
}

function bindingData(binding: KeyBinding, keyVersion: number): Uint8Array<ArrayBuffer> {
  return utf8(`messaging/v1/invite-key|${keyVersion}|${binding.roomId}|${binding.userId}`)
}

async function expand(material: BufferSource, info: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', material, 'HKDF', false, ['deriveBits'])
  return await crypto.subtle.deriveBits({
    name: 'HKDF',
    hash: 'SHA-256',
    salt: new Uint8Array(32),
    info,
  }, key, 256)
}

function secretBytes(secret: string): Uint8Array<ArrayBuffer> {
  if (!SECRET.test(secret))
    throw new TypeError('Malformed invitation secret')
  return fromBase64Url(secret)
}

export function newInviteSecret(): string {
  return toBase64Url(randomBytes(SECRET_LENGTH))
}

export function isInviteSecret(value: string): boolean {
  return SECRET.test(value)
}

export async function inviteIdOf(secret: string): Promise<string> {
  return toBase64Url(await expand(secretBytes(secret), ID_INFO))
}

export function normalizePassphrase(input: string): string | undefined {
  const passphrase = input.normalize('NFKC').trim()
  const length = [...passphrase].length
  return length >= PASSPHRASE_MIN_LENGTH && length <= PASSPHRASE_MAX_LENGTH
    ? passphrase
    : undefined
}

export async function deriveInviteAccess(secret: string, passphrase: string, iterations = PASSPHRASE_ITERATIONS): Promise<InviteAccess> {
  const normalized = normalizePassphrase(passphrase)
  if (!normalized)
    throw new TypeError('The passphrase does not have an accepted length')
  const password = await crypto.subtle.importKey('raw', utf8(normalized), 'PBKDF2', false, ['deriveBits'])
  const stretched = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: await expand(secretBytes(secret), SALT_INFO),
      iterations,
    },
    password,
    256,
  )
  return {
    verifier: toBase64Url(await expand(stretched, VERIFIER_INFO)),
    key: await crypto.subtle.importKey('raw', await expand(stretched, WRAP_INFO), 'AES-GCM', false, ['encrypt', 'decrypt']),
  }
}

export async function wrapMasterKeyForInvite(raw: Uint8Array<ArrayBuffer>, access: InviteAccess, binding: KeyBinding): Promise<WrappedKey> {
  return await encryptMasterKey(raw, access.key, bindingData(binding, MASTER_KEY_VERSION))
}

export async function unwrapInvitedMasterKey(wrapped: WrappedKey, access: InviteAccess, binding: KeyBinding): Promise<Uint8Array<ArrayBuffer>> {
  if (wrapped.keyVersion !== MASTER_KEY_VERSION)
    throw new TypeError('Unsupported key version')
  return await decryptMasterKey(wrapped, access.key, bindingData(binding, wrapped.keyVersion))
}
