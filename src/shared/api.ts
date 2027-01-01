import type { RoomLocation } from './location.ts'

export const ROOM_NAME_MAX_LENGTH = 40
export const PASSKEY_LIMIT = 5
export const MASTER_KEY_VERSION = 1
export const WRAPPED_KEY_PATTERN = /^[\w-]{80}$/

export interface RoomSession {
  userId: string
  admin: boolean
  roomName: string
}

export type SiteResponse =
  | { kind: 'base', location: RoomLocation }
  | { kind: 'room', roomId: string, session: RoomSession | null }
  | { kind: 'none' }

export interface WrappedKey {
  keyVersion: number
  data: string
}

export interface CredentialDescriptorJSON {
  type: 'public-key'
  id: string
  transports?: string[]
}

export interface CreationOptionsJSON {
  rp: { id: string, name: string }
  user: { id: string, name: string, displayName: string }
  challenge: string
  pubKeyCredParams: { type: 'public-key', alg: number }[]
  authenticatorSelection: { residentKey: 'required', userVerification: 'required' }
  excludeCredentials: CredentialDescriptorJSON[]
}

export interface RequestOptionsJSON {
  rpId: string
  challenge: string
  userVerification: 'required'
  allowCredentials: CredentialDescriptorJSON[]
}

export interface RegistrationJSON {
  id: string
  rawId: string
  type: 'public-key'
  authenticatorAttachment?: string
  response: {
    clientDataJSON: string
    attestationObject: string
    transports?: string[]
  }
}

export interface AuthenticationJSON {
  id: string
  rawId: string
  type: 'public-key'
  authenticatorAttachment?: string
  response: {
    clientDataJSON: string
    authenticatorData: string
    signature: string
    userHandle?: string
  }
}

export interface CreateRoomRequest {
  name: string
  location: RoomLocation
}

export interface CreateRoomResponse {
  roomId: string
  setupToken: string
}

export interface SetupOptionsRequest {
  setupToken: string
}

export interface SetupOptionsResponse {
  options: CreationOptionsJSON
  userId: string
  roomName: string
  expiresIn: number
}

export interface SetupFinishRequest {
  setupToken: string
  credential: RegistrationJSON
  wrappedKey: WrappedKey
}

export interface SetupFinishResponse {
  session: RoomSession
}

export interface AuthOptionsResponse {
  options: RequestOptionsJSON
  expiresIn: number
}

export interface AuthFinishRequest {
  credential: AuthenticationJSON
}

export interface AuthFinishResponse {
  session: RoomSession
  wrappedKey: WrappedKey
}

export interface PasskeysResponse {
  count: number
  limit: number
}

export interface AddPasskeyOptionsResponse {
  options: CreationOptionsJSON
  userId: string
  expiresIn: number
}

export interface AddPasskeyFinishRequest {
  credential: RegistrationJSON
  wrappedKey: WrappedKey
}

export type ApiErrorCode =
  | 'not_found'
  | 'bad_origin'
  | 'bad_request'
  | 'too_large'
  | 'room_not_found'
  | 'setup_unavailable'
  | 'challenge_expired'
  | 'verification_failed'
  | 'unknown_credential'
  | 'not_entered'
  | 'auth_required'
  | 'passkey_limit'
  | 'unavailable'

export interface ApiErrorBody {
  error: ApiErrorCode
}

export function normalizeRoomName(input: unknown): string | undefined {
  if (typeof input !== 'string')
    return undefined
  const name = input.normalize('NFC').replace(/\s+/gu, ' ').trim()
  const length = [...name].length
  if (length === 0 || length > ROOM_NAME_MAX_LENGTH)
    return undefined
  if (/[\p{Cc}\p{Co}\p{Cs}\p{Cn}\u202A-\u202E\u2066-\u2069]/u.test(name))
    return undefined
  return name
}
