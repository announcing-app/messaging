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

async function wrappingKey(prf: BufferSource): Promise<CryptoKey> {
  if (prf.byteLength !== PRF_LENGTH)
    throw new TypeError('Unexpected PRF output length')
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

async function importMasterKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  if (raw.byteLength !== MASTER_KEY_LENGTH)
    throw new TypeError('Unexpected master key length')
  return await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey'])
}

export async function wrapMasterKey(raw: Uint8Array<ArrayBuffer>, prf: BufferSource, binding: KeyBinding): Promise<WrappedKey> {
  const iv = randomBytes(IV_LENGTH)
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: bindingData(binding, MASTER_KEY_VERSION),
    },
    await wrappingKey(prf),
    raw,
  ))
  const data = new Uint8Array(iv.length + ciphertext.length)
  data.set(iv)
  data.set(ciphertext, iv.length)
  return {
    keyVersion: MASTER_KEY_VERSION,
    data: toBase64Url(data),
  }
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
  const data = fromBase64Url(wrapped.data)
  return new Uint8Array(await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: data.subarray(0, IV_LENGTH),
      additionalData: bindingData(binding, wrapped.keyVersion),
    },
    await wrappingKey(prf),
    data.subarray(IV_LENGTH),
  ))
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
