import type {
  AddPasskeyFinishRequest,
  AddPasskeyOptionsResponse,
  AuthFinishRequest,
  AuthFinishResponse,
  AuthOptionsResponse,
  PassesResponse,
  PasskeysResponse,
  RevokePassRequest,
  RoomAddressResponse,
  RoomSession,
  SetupFinishRequest,
  SetupFinishResponse,
  SetupOptionsResponse,
  WrappedKey,
} from '../../shared/api.ts'
import type { CreatedPasskey } from './passkey.ts'
import { decodeUserHandle, encodeUserHandle } from '../../shared/handle.ts'
import { createMasterKey, unwrapMasterKey, unwrapMasterKeyBytes, wrapMasterKey } from '../crypto/master.ts'
import { sealText } from '../crypto/sealed.ts'
import { errorCode, get, post } from './api.ts'
import { clearMasterKey, saveMasterKey } from './keystore.ts'
import { createPasskey, localRequest, once, usePasskey } from './passkey.ts'

const FRESHNESS_MARGIN = 60 * 1000

export interface Prepared<T> {
  value: T
  staleAt: number
}

export function prepared<T extends { expiresIn: number }>(value: T): Prepared<T> {
  return { value, staleAt: Date.now() + value.expiresIn - FRESHNESS_MARGIN }
}

export function isFresh<T>(item: Prepared<T> | undefined): item is Prepared<T> {
  return item !== undefined && Date.now() < item.staleAt
}

export async function prepareSetup(setupToken: string): Promise<Prepared<SetupOptionsResponse>> {
  return prepared(await post<SetupOptionsResponse>('/api/room/setup/options', { setupToken }))
}

export async function prepareEntry(): Promise<Prepared<AuthOptionsResponse>> {
  return prepared(await post<AuthOptionsResponse>('/api/room/auth/options'))
}

export async function createCreatorPasskey(setup: SetupOptionsResponse): Promise<CreatedPasskey> {
  return await createPasskey(setup.options)
}

export async function readKeyMaterial(rpId: string, created: CreatedPasskey): Promise<ArrayBuffer | undefined> {
  const used = await usePasskey(localRequest(rpId, [
    {
      type: 'public-key',
      id: created.credential.id,
      transports: created.credential.response.transports,
    },
  ]))
  return used.prf
}

interface PasskeySignals {
  signalUnknownCredential?: (options: { rpId: string, credentialId: string }) => Promise<void>
  signalAllAcceptedCredentials?: (options: { rpId: string, userId: string, allAcceptedCredentialIds: string[] }) => Promise<void>
  signalCurrentUserDetails?: (options: { rpId: string, userId: string, name: string, displayName: string }) => Promise<void>
}

function signals(): PasskeySignals {
  return typeof PublicKeyCredential === 'function'
    ? PublicKeyCredential as unknown as PasskeySignals
    : {}
}

export function discardCredential(rpId: string, credentialId: string): void {
  signals().signalUnknownCredential?.({ rpId, credentialId }).catch(() => {})
}

function inThisRoom(roomId: string, userId: string) {
  return {
    rpId: location.hostname.split('.').slice(1).join('.'),
    userId: encodeUserHandle({ roomId, userId }),
  }
}

export function discardAllPasskeys(roomId: string, userId: string): void {
  signals().signalAllAcceptedCredentials?.({
    ...inThisRoom(roomId, userId),
    allAcceptedCredentialIds: [],
  }).catch(() => {})
}

export function renamePasskeys(roomId: string, userId: string, roomName: string): void {
  signals().signalCurrentUserDetails?.({
    ...inThisRoom(roomId, userId),
    name: roomName,
    displayName: roomName,
  }).catch(() => {})
}

export function discardPasskey(rpId: string, created: CreatedPasskey): void {
  discardCredential(rpId, created.credential.id)
}

export async function finishSetup(input: {
  roomId: string
  setupToken: string
  setup: SetupOptionsResponse
  created: CreatedPasskey
  keyMaterial: ArrayBuffer
  name: string
}): Promise<RoomSession> {
  const { roomId, setup: { userId } } = input
  const { key, wrapped } = await once(input.keyMaterial, prf => createMasterKey(prf, { roomId, userId }))
  const body: SetupFinishRequest = {
    setupToken: input.setupToken,
    credential: input.created.credential,
    wrappedKey: wrapped,
    name: await sealText(key, { purpose: 'username', roomId, id: userId }, input.name),
  }
  const { session } = await post<SetupFinishResponse>('/api/room/setup/finish', body)
  await saveMasterKey({
    key,
    keyVersion: wrapped.keyVersion,
    roomId,
    userId,
  })
  return session
}

export type EntryResult =
  | { kind: 'entered', session: RoomSession }
  | { kind: 'other_room', roomId: string }
  | { kind: 'locked', session: RoomSession }

type Authenticated =
  | { kind: 'other_room', roomId: string }
  | { kind: 'verified', session: RoomSession, wrappedKey: WrappedKey, prf: ArrayBuffer | undefined }

async function authenticate(roomId: string, entry: AuthOptionsResponse): Promise<Authenticated> {
  const used = await usePasskey(entry.options)
  const handle = used.userHandle && decodeUserHandle(used.userHandle)
  if (handle && handle.roomId !== roomId)
    return { kind: 'other_room', roomId: handle.roomId }

  const body: AuthFinishRequest = { credential: used.credential }
  let finished: AuthFinishResponse
  try {
    finished = await post<AuthFinishResponse>('/api/room/auth/finish', body)
  }
  catch (error) {
    if (errorCode(error) === 'unknown_credential')
      discardCredential(entry.options.rpId, used.credential.id)
    throw error
  }
  const { session, wrappedKey } = finished
  return {
    kind: 'verified',
    session,
    wrappedKey,
    prf: used.prf,
  }
}

export async function enterRoom(roomId: string, entry: AuthOptionsResponse): Promise<EntryResult> {
  const result = await authenticate(roomId, entry)
  if (result.kind === 'other_room')
    return result
  const { session, wrappedKey, prf } = result
  if (!prf)
    return { kind: 'locked', session }
  try {
    const key = await once(prf, prf => unwrapMasterKey(wrappedKey, prf, { roomId, userId: session.userId }))
    await saveMasterKey({
      key,
      keyVersion: wrappedKey.keyVersion,
      roomId,
      userId: session.userId,
    })
  }
  catch {
    return { kind: 'locked', session }
  }
  return { kind: 'entered', session }
}

export async function confirmPasskey(roomId: string, entry: AuthOptionsResponse): Promise<boolean> {
  return (await authenticate(roomId, entry)).kind === 'verified'
}

export async function fetchPasses(): Promise<PassesResponse> {
  return await get<PassesResponse>('/api/room/passes')
}

export async function revokeOwnPass(passId: number): Promise<PassesResponse> {
  const body: RevokePassRequest = { passId }
  return await post<PassesResponse>('/api/room/passes/revoke', body)
}

export async function signOutHere(): Promise<void> {
  const { passes } = await fetchPasses()
  const current = passes.find(pass => pass.current)
  if (current)
    await revokeOwnPass(current.id)
  await clearMasterKey()
}

export async function leaveRoom(): Promise<void> {
  await post('/api/room/leave')
  await clearMasterKey()
}

export async function deleteRoom(): Promise<void> {
  await post('/api/room/admin/delete')
}

export async function fetchPasskeys(): Promise<PasskeysResponse> {
  return await get<PasskeysResponse>('/api/room/passkeys')
}

export async function readMasterKey(roomId: string, entry: AuthOptionsResponse): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const result = await authenticate(roomId, entry)
  if (result.kind !== 'verified' || !result.prf)
    return undefined
  try {
    return await once(result.prf, prf => unwrapMasterKeyBytes(result.wrappedKey, prf, { roomId, userId: result.session.userId }))
  }
  catch {
    return undefined
  }
}

export async function prepareAddition(): Promise<AddPasskeyOptionsResponse> {
  return await post<AddPasskeyOptionsResponse>('/api/room/passkeys/options')
}

export async function finishAddition(input: {
  roomId: string
  addition: AddPasskeyOptionsResponse
  created: CreatedPasskey
  keyMaterial: ArrayBuffer
  masterKey: Uint8Array<ArrayBuffer>
}): Promise<PasskeysResponse> {
  const body: AddPasskeyFinishRequest = {
    credential: input.created.credential,
    wrappedKey: await once(input.keyMaterial, prf => wrapMasterKey(input.masterKey, prf, { roomId: input.roomId, userId: input.addition.userId })),
  }
  return await post<PasskeysResponse>('/api/room/passkeys/finish', body)
}

export type FoundRoom =
  | { kind: 'found', label: string }
  | { kind: 'deleted' }
  | { kind: 'unknown' }

export async function findRoom(baseDomain: string): Promise<FoundRoom> {
  const used = await usePasskey(localRequest(baseDomain), { prf: false })
  const handle = used.userHandle && decodeUserHandle(used.userHandle)
  if (!handle)
    return { kind: 'unknown' }
  try {
    const { label } = await get<RoomAddressResponse>(`/api/rooms/${handle.roomId}`)
    return { kind: 'found', label }
  }
  catch (error) {
    if (errorCode(error) !== 'room_not_found')
      throw error
    discardCredential(baseDomain, used.credential.id)
    return { kind: 'deleted' }
  }
}
