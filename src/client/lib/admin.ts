import type { AdminMember, AdminState, CreateInviteRequest, SetPassphraseRequest } from '../../shared/api.ts'
import type { SealContext } from '../crypto/sealed.ts'
import { newUserId } from '../../shared/handle.ts'
import { deriveInviteAccess, inviteIdOf, newInviteSecret, wrapMasterKeyForInvite } from '../crypto/invite.ts'
import { sealText, unsealText } from '../crypto/sealed.ts'
import { get, post } from './api.ts'
import { inviteUrl } from './invites.ts'
import { loadMasterKey } from './keystore.ts'

export interface Member extends Omit<AdminMember, 'name'> {
  name: string | undefined
}

export interface AdminView {
  userId: string
  passphrase: string | undefined
  members: Member[]
  memberLimit: number
}

async function roomKey(): Promise<CryptoKey> {
  const stored = await loadMasterKey()
  if (!stored)
    throw new Error('The room key is not on this device')
  return stored.key
}

async function reveal(key: CryptoKey, context: SealContext, sealed: string | null): Promise<string | undefined> {
  if (sealed === null)
    return undefined
  try {
    return await unsealText(key, context, sealed)
  }
  catch {
    return undefined
  }
}

async function view(roomId: string, state: AdminState): Promise<AdminView> {
  const key = await roomKey()
  return {
    userId: state.userId,
    passphrase: await reveal(key, { purpose: 'passphrase', roomId, id: roomId }, state.passphrase),
    members: await Promise.all(state.members.map(async member => ({
      ...member,
      name: await reveal(key, { purpose: 'username', roomId, id: member.userId }, member.name),
    }))),
    memberLimit: state.memberLimit,
  }
}

export async function fetchAdmin(roomId: string): Promise<AdminView> {
  return await view(roomId, await get<AdminState>('/api/room/admin'))
}

export async function savePassphrase(roomId: string, passphrase: string): Promise<AdminView> {
  const body: SetPassphraseRequest = {
    passphrase: await sealText(await roomKey(), { purpose: 'passphrase', roomId, id: roomId }, passphrase),
  }
  return await view(roomId, await post<AdminState>('/api/room/admin/passphrase', body))
}

export async function createInvite(input: {
  roomId: string
  masterKey: Uint8Array<ArrayBuffer>
  passphrase: string
  member: { userId: string } | { name: string }
}): Promise<{ view: AdminView, userId: string, link: string }> {
  const { roomId } = input
  const userId = 'userId' in input.member
    ? input.member.userId
    : newUserId()
  const secret = newInviteSecret()
  const access = await deriveInviteAccess(secret, input.passphrase)
  const body: CreateInviteRequest = {
    userId,
    name: 'name' in input.member
      ? await sealText(await roomKey(), { purpose: 'username', roomId, id: userId }, input.member.name)
      : undefined,
    inviteId: await inviteIdOf(secret),
    verifier: access.verifier,
    wrappedKey: await wrapMasterKeyForInvite(input.masterKey, access, { roomId, userId }),
  }
  return {
    view: await view(roomId, await post<AdminState>('/api/room/admin/invites', body)),
    userId,
    link: inviteUrl(secret),
  }
}
