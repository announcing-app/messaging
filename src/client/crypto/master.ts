import type { WrappedKey } from '../../shared/api.ts'
import { MASTER_KEY_VERSION } from '../../shared/api.ts'
import { fromBase64Url, randomBytes, toBase64Url, utf8 } from '../../shared/base64url.ts'

export const PRF_SALT = utf8('messaging/v1/prf')

const WRAP_INFO = utf8('messaging/v1/member-wrap')
const MASTER_KEY_LENGTH = 32
const IV_LENGTH = 12
const PRF_LENGTH = 32

export interface KeyBinding {
  roomId: string
  userId: string
}

function bindingData(binding: KeyBinding, keyVersion: number): Uint8Array<ArrayBuffer> {
  return utf8(`messaging/v1/master-key|${keyVersion}|${binding.roomId}|${binding.userId}`)
}

function isOverwritten(secret: BufferSource): boolean {
  const bytes = secret instanceof ArrayBuffer
    ? new Uint8Array(secret)
    : new Uint8Array(secret.buffer, secret.byteOffset, secret.byteLength)
  return bytes.every(byte => byte === 0)
}

async function wrappingKey(prf: BufferSource): Promise<CryptoKey> {
  if (prf.byteLength !== PRF_LENGTH)
    throw new TypeError('Unexpected PRF output length')
  if (isOverwritten(prf))
    throw new TypeError('The PRF output has already been overwritten')
  const material = await crypto.subtle.importKey('raw', prf, 'HKDF', false, ['deriveKey'])
  return await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(32),
      info: WRAP_INFO,
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

function checkMasterKey(raw: Uint8Array<ArrayBuffer>): void {
  if (raw.byteLength !== MASTER_KEY_LENGTH)
    throw new TypeError('Unexpected master key length')
  if (isOverwritten(raw))
    throw new TypeError('The master key has already been overwritten')
}

export async function importMasterKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  checkMasterKey(raw)
  return await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey'])
}

export async function encryptMasterKey(raw: Uint8Array<ArrayBuffer>, key: CryptoKey, additionalData: Uint8Array<ArrayBuffer>): Promise<WrappedKey> {
  checkMasterKey(raw)
  const iv = randomBytes(IV_LENGTH)
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, raw))
  const data = new Uint8Array(iv.length + ciphertext.length)
  data.set(iv)
  data.set(ciphertext, iv.length)
  return {
    keyVersion: MASTER_KEY_VERSION,
    data: toBase64Url(data),
  }
}

export async function decryptMasterKey(wrapped: WrappedKey, key: CryptoKey, additionalData: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const data = fromBase64Url(wrapped.data)
  return new Uint8Array(await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: data.subarray(0, IV_LENGTH),
      additionalData,
    },
    key,
    data.subarray(IV_LENGTH),
  ))
}

export async function wrapMasterKey(raw: Uint8Array<ArrayBuffer>, prf: BufferSource, binding: KeyBinding): Promise<WrappedKey> {
  return await encryptMasterKey(raw, await wrappingKey(prf), bindingData(binding, MASTER_KEY_VERSION))
}

export async function createMasterKey(prf: BufferSource, binding: KeyBinding): Promise<{ key: CryptoKey, wrapped: WrappedKey }> {
  const raw = randomBytes(MASTER_KEY_LENGTH)
  try {
    return {
      key: await importMasterKey(raw),
      wrapped: await wrapMasterKey(raw, prf, binding),
    }
  }
  finally {
    raw.fill(0)
  }
}

export async function unwrapMasterKeyBytes(wrapped: WrappedKey, prf: BufferSource, binding: KeyBinding): Promise<Uint8Array<ArrayBuffer>> {
  if (wrapped.keyVersion !== MASTER_KEY_VERSION)
    throw new TypeError('Unsupported key version')
  return await decryptMasterKey(wrapped, await wrappingKey(prf), bindingData(binding, wrapped.keyVersion))
}

export async function unwrapMasterKey(wrapped: WrappedKey, prf: BufferSource, binding: KeyBinding): Promise<CryptoKey> {
  const raw = await unwrapMasterKeyBytes(wrapped, prf, binding)
  try {
    return await importMasterKey(raw)
  }
  finally {
    raw.fill(0)
  }
}
