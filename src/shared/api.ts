import type { StorageUse } from './images.ts'
import type { PlannedDeletion } from './lifetime.ts'
import type { RoomLocation } from './location.ts'

export const ROOM_NAME_MAX_LENGTH = 40
export const PASSKEY_LIMIT = 5
export const MEMBER_LIMIT = 50
export const MEMBER_NAME_MAX_LENGTH = 40
export const INVITE_FAILURE_LIMIT = 10
export const PASSPHRASE_MIN_LENGTH = 8
export const PASSPHRASE_MAX_LENGTH = 100
export const SEALED_NAME_PATTERN = /^[\w-]{254}$/
export const SEALED_PASSPHRASE_PATTERN = /^[\w-]{574}$/
export const ICON_SIZE = 16384
export const SEALED_ICON_PATTERN = /^[\w-]{21884}$/
export const MASTER_KEY_VERSION = 1
export const WRAPPED_KEY_PATTERN = /^[\w-]{80}$/

export interface RoomSession {
  userId: string
  admin: boolean
  roomName: string
}

export interface CreationTerms {
  code: boolean
  challenge: string | null
}

export interface LegalLinks {
  terms: string | null
  privacy: string | null
}

export type SiteResponse =
  | { kind: 'base', location: RoomLocation, creation: CreationTerms, legal: LegalLinks }
  | { kind: 'room', roomId: string, session: RoomSession | null, legal: LegalLinks }
  | { kind: 'moved', label: string }
  | { kind: 'none' }

export interface RoomAddressResponse {
  label: string
}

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
  code?: string
  challenge?: string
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
  name: string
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

export type MemberStatus = 'invited' | 'active' | 'suspended'

export interface PassSummary {
  id: number
  device: string
  createdAt: number
  lastUsedAt: number
  current: boolean
}

export interface PassesResponse {
  passes: PassSummary[]
}

export interface RevokePassRequest {
  passId: number
}

export const DELETE_LIMIT = 100

export interface DeleteMessagesRequest {
  ids: string[]
}

export interface AdminMember {
  userId: string
  name: string
  displayName: string | null
  admin: boolean
  status: MemberStatus
  invite: { expiresAt: number, failures: number } | null
  passes: PassSummary[]
}

export interface AdminState {
  userId: string
  roomName: string
  passphrase: string | null
  joiningPaused: boolean
  members: AdminMember[]
  memberLimit: number
  storage: StorageUse
  deletion: PlannedDeletion | null
}

export interface RenameRoomRequest {
  name: string
}

export interface RenameMemberRequest {
  userId: string
  name: string
}

export interface MemberRequest {
  userId: string
}

export interface SetRoleRequest {
  userId: string
  admin: boolean
}

export interface RevokeMemberPassRequest {
  userId: string
  passId: number
}

export interface SetJoiningRequest {
  paused: boolean
}

export interface SetPassphraseRequest {
  passphrase: string
}

export interface CreateInviteRequest {
  userId: string
  name?: string
  inviteId: string
  verifier: string
  wrappedKey: WrappedKey
}

export interface InvitePeekRequest {
  inviteId: string
}

export interface InvitePeekResponse {
  roomName: string
}

export interface InviteOpenRequest {
  inviteId: string
  verifier: string
}

export interface InviteOpenResponse {
  options: CreationOptionsJSON
  userId: string
  wrappedKey: WrappedKey
  expiresIn: number
}

export interface InviteFinishRequest {
  inviteId: string
  verifier: string
  credential: RegistrationJSON
  wrappedKey: WrappedKey
}

export interface InviteFinishResponse {
  session: RoomSession
}

export interface ProfileResponse {
  name: string
  displayName: string | null
  icon: string | null
}

export interface ProfileRequest {
  displayName?: string | null
  icon?: string | null
}

export interface IconResponse {
  version: number
  icon: string
}

export type ApiErrorCode =
  | 'not_found'
  | 'bad_origin'
  | 'bad_request'
  | 'too_large'
  | 'room_not_found'
  | 'moved'
  | 'slow_down'
  | 'setup_unavailable'
  | 'challenge_expired'
  | 'verification_failed'
  | 'unknown_credential'
  | 'not_entered'
  | 'auth_required'
  | 'passkey_limit'
  | 'forbidden'
  | 'passphrase_required'
  | 'member_limit'
  | 'invite_unavailable'
  | 'wrong_passphrase'
  | 'joining_paused'
  | 'last_admin'
  | 'duplicate'
  | 'storage_full'
  | 'push_expired'
  | 'code_required'
  | 'code_invalid'
  | 'challenge_failed'
  | 'address_limit'
  | 'day_limit'
  | 'unavailable'

export interface ApiErrorBody {
  error: ApiErrorCode
  remaining?: number
}

export function normalizeMemberName(input: unknown): string | undefined {
  if (typeof input !== 'string')
    return undefined
  const name = input.normalize('NFC').replace(/\s+/gu, ' ').trim()
  const length = [...name].length
  if (length === 0 || length > MEMBER_NAME_MAX_LENGTH)
    return undefined
  if (/[\p{Cc}\p{Co}\p{Cs}\p{Cn}\u202A-\u202E\u2066-\u2069]/u.test(name))
    return undefined
  return name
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
