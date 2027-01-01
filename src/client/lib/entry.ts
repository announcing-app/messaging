import type {
  AddPasskeyFinishRequest,
  AddPasskeyOptionsResponse,
  AuthFinishRequest,
  AuthFinishResponse,
  AuthOptionsResponse,
  PasskeysResponse,
  RoomSession,
  SetupFinishRequest,
  SetupFinishResponse,
  SetupOptionsResponse,
  WrappedKey,
} from '../../shared/api.ts'
import type { CreatedPasskey } from './passkey.ts'
import { decodeUserHandle } from '../../shared/handle.ts'
import { createMasterKey, unwrapMasterKey, unwrapMasterKeyBytes, wrapMasterKey } from '../crypto/master.ts'
import { get, post } from './api.ts'
import { saveMasterKey } from './keystore.ts'
import { createPasskey, localRequest, usePasskey } from './passkey.ts'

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

export function discardPasskey(rpId: string, created: CreatedPasskey): void {
  const signal = (PublicKeyCredential as unknown as {
    signalUnknownCredential?: (options: { rpId: string, credentialId: string }) => Promise<void>
  }).signalUnknownCredential
  if (typeof signal !== 'function')
    return
  signal.call(PublicKeyCredential, { rpId, credentialId: created.credential.id }).catch(() => {})
}

export async function finishSetup(input: {
  roomId: string
  setupToken: string
  setup: SetupOptionsResponse
  created: CreatedPasskey
  keyMaterial: ArrayBuffer
}): Promise<RoomSession> {
  const { key, wrapped } = await createMasterKey(input.keyMaterial, { roomId: input.roomId, userId: input.setup.userId })
  const body: SetupFinishRequest = {
    setupToken: input.setupToken,
    credential: input.created.credential,
    wrappedKey: wrapped,
  }
  const { session } = await post<SetupFinishResponse>('/api/room/setup/finish', body)
  await saveMasterKey({ key, keyVersion: wrapped.keyVersion })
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
  const { session, wrappedKey } = await post<AuthFinishResponse>('/api/room/auth/finish', body)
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
    const key = await unwrapMasterKey(wrappedKey, prf, { roomId, userId: session.userId })
    await saveMasterKey({ key, keyVersion: wrappedKey.keyVersion })
  }
  catch {
    return { kind: 'locked', session }
  }
  return { kind: 'entered', session }
}

export async function fetchPasskeys(): Promise<PasskeysResponse> {
  return await get<PasskeysResponse>('/api/room/passkeys')
}

export async function readMasterKey(roomId: string, entry: AuthOptionsResponse): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const result = await authenticate(roomId, entry)
  if (result.kind !== 'verified' || !result.prf)
    return undefined
  try {
    return await unwrapMasterKeyBytes(result.wrappedKey, result.prf, { roomId, userId: result.session.userId })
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
    wrappedKey: await wrapMasterKey(input.masterKey, input.keyMaterial, { roomId: input.roomId, userId: input.addition.userId }),
  }
  return await post<PasskeysResponse>('/api/room/passkeys/finish', body)
}

export async function findRoom(baseDomain: string): Promise<string | undefined> {
  const used = await usePasskey(localRequest(baseDomain), { prf: false })
  return used.userHandle
    ? decodeUserHandle(used.userHandle)?.roomId
    : undefined
}
