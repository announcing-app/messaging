import type {
  InviteFinishRequest,
  InviteFinishResponse,
  InviteOpenRequest,
  InviteOpenResponse,
  InvitePeekRequest,
  InvitePeekResponse,
  RoomSession,
} from '../../shared/api.ts'
import type { Prepared } from './entry.ts'
import type { CreatedPasskey } from './passkey.ts'
import { deriveInviteAccess, inviteIdOf, isInviteSecret, unwrapInvitedMasterKey } from '../crypto/invite.ts'
import { importMasterKey, wrapMasterKey } from '../crypto/master.ts'
import { post } from './api.ts'
import { prepared } from './entry.ts'
import { saveMasterKey } from './keystore.ts'
import { once } from './passkey.ts'

const LINK_PREFIX = '#invite='

export interface InviteLink {
  secret: string
  inviteId: string
}

export interface OpenedInvite {
  link: InviteLink
  verifier: string
  userId: string
  masterKey: Uint8Array<ArrayBuffer>
  creation: Prepared<InviteOpenResponse>
}

export function readInviteSecret(hash: string): string | undefined {
  const secret = hash.startsWith(LINK_PREFIX)
    ? hash.slice(LINK_PREFIX.length)
    : ''
  return isInviteSecret(secret)
    ? secret
    : undefined
}

export function inviteUrl(secret: string): string {
  return `${location.origin}/?openExternalBrowser=1${LINK_PREFIX}${secret}`
}

export async function peekInvite(secret: string): Promise<{ link: InviteLink, roomName: string }> {
  const link = { secret, inviteId: await inviteIdOf(secret) }
  const body: InvitePeekRequest = { inviteId: link.inviteId }
  const { roomName } = await post<InvitePeekResponse>('/api/room/invite/peek', body)
  return { link, roomName }
}

async function open(link: InviteLink, verifier: string): Promise<Prepared<InviteOpenResponse>> {
  const body: InviteOpenRequest = { inviteId: link.inviteId, verifier }
  return prepared(await post<InviteOpenResponse>('/api/room/invite/open', body))
}

export async function openInvite(roomId: string, link: InviteLink, passphrase: string): Promise<OpenedInvite> {
  const access = await deriveInviteAccess(link.secret, passphrase)
  const creation = await open(link, access.verifier)
  const { userId, wrappedKey } = creation.value
  return {
    link,
    verifier: access.verifier,
    userId,
    masterKey: await unwrapInvitedMasterKey(wrappedKey, access, { roomId, userId }),
    creation,
  }
}

export async function refreshInvite(opened: OpenedInvite): Promise<void> {
  opened.creation = await open(opened.link, opened.verifier)
}

export async function finishInvite(input: {
  roomId: string
  opened: OpenedInvite
  created: CreatedPasskey
  keyMaterial: ArrayBuffer
}): Promise<RoomSession> {
  const { roomId, opened } = input
  const wrappedKey = await once(input.keyMaterial, prf => wrapMasterKey(opened.masterKey, prf, { roomId, userId: opened.userId }))
  const body: InviteFinishRequest = {
    inviteId: opened.link.inviteId,
    verifier: opened.verifier,
    credential: input.created.credential,
    wrappedKey,
  }
  const { session } = await post<InviteFinishResponse>('/api/room/invite/finish', body)
  await saveMasterKey({
    key: await importMasterKey(opened.masterKey),
    keyVersion: wrappedKey.keyVersion,
    roomId,
    userId: opened.userId,
  })
  opened.masterKey.fill(0)
  return session
}
