import { MASTER_KEY_VERSION, MEMBER_NAME_MAX_LENGTH, PASSPHRASE_MAX_LENGTH } from '../../shared/api.ts'
import { fromBase64Url, randomBytes, toBase64Url, utf8 } from '../../shared/base64url.ts'
import { PREVIEW_MAX_LENGTH } from '../../shared/push.ts'

export type SealPurpose = 'username' | 'passphrase' | 'message' | 'preview' | 'reaction' | 'display-name' | 'icon' | 'image' | 'thumbnail'

export interface SealContext {
  purpose: SealPurpose
  roomId: string
  id: string
}

export interface TextContext extends SealContext {
  purpose: 'username' | 'passphrase' | 'display-name' | 'preview'
}

const IV_LENGTH = 12
const HEADER_LENGTH = 1 + IV_LENGTH
const PADDING_MARK = 0x80
const LONGEST_CHARACTER = 4
const TEXT_SIZE: Record<TextContext['purpose'], number> = {
  'username': MEMBER_NAME_MAX_LENGTH * LONGEST_CHARACTER + 1,
  'display-name': MEMBER_NAME_MAX_LENGTH * LONGEST_CHARACTER + 1,
  'passphrase': PASSPHRASE_MAX_LENGTH * LONGEST_CHARACTER + 1,
  'preview': PREVIEW_MAX_LENGTH * LONGEST_CHARACTER + 1,
}

async function dataKey(master: CryptoKey, context: SealContext): Promise<CryptoKey> {
  return await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(32),
      info: utf8(`messaging/v1/data-key|${context.purpose}|${context.id}`),
    },
    master,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

function associatedData(context: SealContext, keyVersion: number): Uint8Array<ArrayBuffer> {
  return utf8(`messaging/v1/data|${keyVersion}|${context.purpose}|${context.roomId}|${context.id}`)
}

export async function sealBytes(master: CryptoKey, context: SealContext, plaintext: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const iv = randomBytes(IV_LENGTH)
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: associatedData(context, MASTER_KEY_VERSION),
    },
    await dataKey(master, context),
    plaintext,
  ))
  const data = new Uint8Array(HEADER_LENGTH + ciphertext.length)
  data[0] = MASTER_KEY_VERSION
  data.set(iv, 1)
  data.set(ciphertext, HEADER_LENGTH)
  return data
}

export async function unsealBytes(master: CryptoKey, context: SealContext, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  if (data[0] !== MASTER_KEY_VERSION)
    throw new TypeError('Unsupported key version')
  return new Uint8Array(await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: data.subarray(1, HEADER_LENGTH),
      additionalData: associatedData(context, data[0]),
    },
    await dataKey(master, context),
    data.subarray(HEADER_LENGTH),
  ))
}

export async function seal(master: CryptoKey, context: SealContext, plaintext: Uint8Array<ArrayBuffer>): Promise<string> {
  return toBase64Url(await sealBytes(master, context, plaintext))
}

export async function unseal(master: CryptoKey, context: SealContext, sealed: string): Promise<Uint8Array<ArrayBuffer>> {
  return await unsealBytes(master, context, fromBase64Url(sealed))
}

export function pad(bytes: Uint8Array<ArrayBuffer>, size: number): Uint8Array<ArrayBuffer> {
  if (bytes.length >= size)
    throw new RangeError('The data is too long to pad')
  const padded = new Uint8Array(size)
  padded.set(bytes)
  padded[bytes.length] = PADDING_MARK
  return padded
}

export function unpad(padded: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const end = padded.findLastIndex(byte => byte !== 0)
  if (padded[end] !== PADDING_MARK)
    throw new TypeError('Malformed padding')
  return padded.subarray(0, end)
}

export async function sealText(master: CryptoKey, context: TextContext, text: string): Promise<string> {
  return await seal(master, context, pad(utf8(text), TEXT_SIZE[context.purpose]))
}

export async function unsealText(master: CryptoKey, context: TextContext, sealed: string): Promise<string> {
  const padded = await unseal(master, context, sealed)
  if (padded.length !== TEXT_SIZE[context.purpose])
    throw new TypeError('Malformed sealed text')
  return new TextDecoder('utf-8', { fatal: true }).decode(unpad(padded))
}
