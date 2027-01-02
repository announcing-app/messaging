import { openDisplayName } from '../crypto/profile.ts'
import { unsealText } from '../crypto/sealed.ts'

export interface SealedNames {
  userId: string
  name: string | null
  displayName: string | null
}

export async function openName(key: CryptoKey, roomId: string, { userId, name, displayName }: SealedNames): Promise<string | undefined> {
  if (displayName !== null) {
    try {
      return await openDisplayName(key, { roomId, userId }, displayName)
    }
    catch {}
  }
  if (name !== null) {
    try {
      return await unsealText(key, { purpose: 'username', roomId, id: userId }, name)
    }
    catch {}
  }
  return undefined
}
