import { fromBase64Url, randomToken, toBase64Url, utf8 } from './base64url.ts'
import { isValidRoomId } from './subdomain.ts'

export interface UserHandle {
  roomId: string
  userId: string
}

const USER_ID = /^[\w-]{22}$/

export function newUserId(): string {
  return randomToken(16)
}

export function isUserId(value: unknown): value is string {
  return typeof value === 'string' && USER_ID.test(value)
}

export function encodeUserHandle(handle: UserHandle): string {
  return toBase64Url(utf8(`${handle.roomId}.${handle.userId}`))
}

export function decodeUserHandle(handle: string | ArrayBuffer | Uint8Array): UserHandle | undefined {
  let text: string
  try {
    const bytes = typeof handle === 'string'
      ? fromBase64Url(handle)
      : handle
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  }
  catch {
    return undefined
  }
  const separator = text.indexOf('.')
  if (separator < 0)
    return undefined
  const roomId = text.slice(0, separator)
  const userId = text.slice(separator + 1)
  if (!isValidRoomId(roomId) || !isUserId(userId))
    return undefined
  return { roomId, userId }
}
