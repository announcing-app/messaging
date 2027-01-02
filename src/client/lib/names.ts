import { normalizeMemberName } from '../../shared/api.ts'
import { openDisplayName } from '../crypto/profile.ts'
import { unsealText } from '../crypto/sealed.ts'
import { m } from '../paraglide/messages.js'

export interface SealedNames {
  userId: string
  name: string
  displayName: string | null
}

export interface OpenedNames {
  username: string | undefined
  displayName: string | undefined
}

export interface ShownNames {
  name: string
  username: string | undefined
}

async function opened(open: () => Promise<string>): Promise<string | undefined> {
  try {
    const name = await open()
    return normalizeMemberName(name) === name
      ? name
      : undefined
  }
  catch {
    return undefined
  }
}

export async function openNames(key: CryptoKey, roomId: string, { userId, name, displayName }: SealedNames): Promise<OpenedNames> {
  return {
    username: await opened(() => unsealText(key, { purpose: 'username', roomId, id: userId }, name)),
    displayName: displayName === null
      ? undefined
      : await opened(() => openDisplayName(key, { roomId, userId }, displayName)),
  }
}

export function shownNames({ username, displayName }: OpenedNames): ShownNames | undefined {
  if (displayName === undefined || displayName === username) {
    return username === undefined
      ? undefined
      : { name: username, username: undefined }
  }
  return { name: displayName, username: username ?? m.member_unnamed() }
}

export function fullName(names: OpenedNames): string | undefined {
  const shown = shownNames(names)
  return shown?.username === undefined
    ? shown?.name
    : `${shown.name} (${shown.username})`
}
