import type { Bytes } from '../../shared/base64url.ts'
import { randomBytes, utf8 } from '../../shared/base64url.ts'

export const PUSH_BODY_MAX_SIZE = 4096

const SALT_LENGTH = 16
const TAG_LENGTH = 16
const PUBLIC_KEY_LENGTH = 65
const HEADER_LENGTH = SALT_LENGTH + 4 + 1 + PUBLIC_KEY_LENGTH
const LAST_RECORD = 0x02
const ECDH = { name: 'ECDH', namedCurve: 'P-256' }

export interface PushKeys {
  p256dh: Bytes
  auth: Bytes
}

export interface PushSecrets {
  salt: Bytes
  keyPair: CryptoKeyPair
}

function concat(...parts: Uint8Array[]): Bytes {
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0))
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

async function derive(secret: ArrayBuffer, salt: Bytes, info: Bytes, length: number): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits'])
  return await crypto.subtle.deriveBits({
    name: 'HKDF',
    hash: 'SHA-256',
    salt,
    info,
  }, key, length * 8)
}

async function newSecrets(): Promise<PushSecrets> {
  return {
    salt: randomBytes(SALT_LENGTH),
    keyPair: await crypto.subtle.generateKey(ECDH, true, ['deriveBits']) as CryptoKeyPair,
  }
}

export async function encryptPush(message: Bytes, keys: PushKeys, paddedSize = message.length + 1, secrets?: PushSecrets): Promise<Bytes> {
  if (message.length >= paddedSize || HEADER_LENGTH + paddedSize + TAG_LENGTH > PUSH_BODY_MAX_SIZE)
    throw new RangeError('The push message does not fit')
  const { salt, keyPair } = secrets ?? await newSecrets()
  const receiver = await crypto.subtle.importKey('raw', keys.p256dh, ECDH, false, [])
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: receiver } as unknown as SubtleCryptoDeriveKeyAlgorithm, keyPair.privateKey, 256)
  const sender = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey) as ArrayBuffer)
  const material = await derive(shared, keys.auth, concat(utf8('WebPush: info\0'), keys.p256dh, sender), 32)
  const key = await crypto.subtle.importKey(
    'raw',
    await derive(material, salt, utf8('Content-Encoding: aes128gcm\0'), 16),
    'AES-GCM',
    false,
    ['encrypt'],
  )
  const iv = await derive(material, salt, utf8('Content-Encoding: nonce\0'), 12)

  const record = new Uint8Array(paddedSize)
  record.set(message)
  record[message.length] = LAST_RECORD
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, record))

  const sizes = new Uint8Array(5)
  new DataView(sizes.buffer).setUint32(0, PUSH_BODY_MAX_SIZE)
  sizes[4] = sender.length
  return concat(salt, sizes, sender, ciphertext)
}
