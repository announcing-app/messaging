import type {
  AdminMember,
  AdminState,
  CreateInviteRequest,
  MemberRequest,
  RenameMemberRequest,
  RenameRoomRequest,
  RevokeMemberPassRequest,
  SetJoiningRequest,
  SetPassphraseRequest,
  SetRoleRequest,
} from '../../shared/api.ts'
import type { StorageUse } from '../../shared/images.ts'
import type { PlannedDeletion } from '../../shared/lifetime.ts'
import { newUserId } from '../../shared/handle.ts'
import { deriveInviteAccess, inviteIdOf, newInviteSecret, wrapMasterKeyForInvite } from '../crypto/invite.ts'
import { sealText, unsealText } from '../crypto/sealed.ts'
import { get, post } from './api.ts'
import { inviteUrl } from './invites.ts'
import { loadMasterKey } from './keystore.ts'
import { openNames } from './names.ts'

export interface Member extends Omit<AdminMember, 'name' | 'displayName'> {
  name: string | undefined
  displayName: string | undefined
}

export interface AdminView {
  userId: string
  roomName: string
  passphrase: string | undefined
  joiningPaused: boolean
  members: Member[]
  memberLimit: number
  storage: StorageUse
  deletion: PlannedDeletion | null
}

async function roomKey(roomId: string): Promise<CryptoKey> {
  const key = await loadMasterKey(roomId)
  if (!key)
    throw new Error('The room key is not on this device')
  return key
}

async function openPassphrase(key: CryptoKey, roomId: string, sealed: string | null): Promise<string | undefined> {
  if (sealed === null)
    return undefined
  try {
    return await unsealText(key, { purpose: 'passphrase', roomId, id: roomId }, sealed)
  }
  catch {
    return undefined
  }
}

async function view(roomId: string, state: AdminState): Promise<AdminView> {
  const key = await roomKey(roomId)
  return {
    userId: state.userId,
    roomName: state.roomName,
    passphrase: await openPassphrase(key, roomId, state.passphrase),
    joiningPaused: state.joiningPaused,
    members: await Promise.all(state.members.map(async (member) => {
      const { username, displayName } = await openNames(key, roomId, member)
      return { ...member, name: username, displayName }
    })),
    memberLimit: state.memberLimit,
    storage: state.storage,
    deletion: state.deletion,
  }
}

export async function fetchAdmin(roomId: string): Promise<AdminView> {
  return await view(roomId, await get<AdminState>('/api/room/admin'))
}

export async function renameRoom(roomId: string, name: string): Promise<AdminView> {
  const body: RenameRoomRequest = { name }
  return await view(roomId, await post<AdminState>('/api/room/admin/name', body))
}

export async function savePassphrase(roomId: string, passphrase: string): Promise<AdminView> {
  const body: SetPassphraseRequest = {
    passphrase: await sealText(await roomKey(roomId), { purpose: 'passphrase', roomId, id: roomId }, passphrase),
  }
  return await view(roomId, await post<AdminState>('/api/room/admin/passphrase', body))
}

export async function renameMember(roomId: string, userId: string, name: string): Promise<AdminView> {
  const body: RenameMemberRequest = {
    userId,
    name: await sealText(await roomKey(roomId), { purpose: 'username', roomId, id: userId }, name),
  }
  return await view(roomId, await post<AdminState>('/api/room/admin/members/rename', body))
}

export async function clearProfile(roomId: string, userId: string): Promise<AdminView> {
  const body: MemberRequest = { userId }
  return await view(roomId, await post<AdminState>('/api/room/admin/members/clear', body))
}

export async function suspendMember(roomId: string, userId: string): Promise<AdminView> {
  const body: MemberRequest = { userId }
  return await view(roomId, await post<AdminState>('/api/room/admin/members/suspend', body))
}

export async function setRole(roomId: string, userId: string, admin: boolean): Promise<AdminView> {
  const body: SetRoleRequest = { userId, admin }
  return await view(roomId, await post<AdminState>('/api/room/admin/members/role', body))
}

export async function revokeInvite(roomId: string, userId: string): Promise<AdminView> {
  const body: MemberRequest = { userId }
  return await view(roomId, await post<AdminState>('/api/room/admin/invites/revoke', body))
}

export async function revokeMemberPass(roomId: string, userId: string, passId: number): Promise<AdminView> {
  const body: RevokeMemberPassRequest = { userId, passId }
  return await view(roomId, await post<AdminState>('/api/room/admin/passes/revoke', body))
}

export async function setJoining(roomId: string, paused: boolean): Promise<AdminView> {
  const body: SetJoiningRequest = { paused }
  return await view(roomId, await post<AdminState>('/api/room/admin/joining', body))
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
      ? await sealText(await roomKey(roomId), { purpose: 'username', roomId, id: userId }, input.member.name)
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
