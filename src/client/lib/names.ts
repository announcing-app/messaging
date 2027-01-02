import { normalizeMemberName } from '../../shared/api.ts'
import { openDisplayName } from '../crypto/profile.ts'
import { unsealText } from '../crypto/sealed.ts'

export interface SealedNames {
  userId: string
  name: string
  displayName: string | null
}

export interface OpenedNames {
  username: string | undefined
  displayName: string | undefined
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

export function fullName({ username, displayName }: OpenedNames): string | undefined {
  return username && displayName && username !== displayName
    ? `${displayName} (${username})`
    : displayName ?? username
}

function lookalike(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/[\s\p{Cf}\p{P}]/gu, '')
}

export function namesShown(members: Map<string, OpenedNames>): Map<string, string> {
  const owners = new Map<string, Set<string>>()
  for (const [userId, { username, displayName }] of members) {
    for (const name of [username, displayName]) {
      if (name === undefined)
        continue
      const look = lookalike(name)
      owners.set(look, (owners.get(look) ?? new Set()).add(userId))
    }
  }
  const shown = new Map<string, string>()
  for (const [userId, names] of members) {
    const short = names.displayName ?? names.username
    if (short === undefined)
      continue
    shown.set(userId, owners.get(lookalike(short))!.size > 1
      ? fullName(names)!
      : short)
  }
  return shown
}
