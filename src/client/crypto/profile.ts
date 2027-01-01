import { ICON_SIZE } from '../../shared/api.ts'
import { pad, seal, sealText, unpad, unseal, unsealText } from './sealed.ts'

export interface ProfileBinding {
  roomId: string
  userId: string
}

function contextOf<Purpose extends 'display-name' | 'icon'>(purpose: Purpose, binding: ProfileBinding) {
  return {
    purpose,
    roomId: binding.roomId,
    id: binding.userId,
  }
}

export async function sealDisplayName(master: CryptoKey, binding: ProfileBinding, name: string): Promise<string> {
  return await sealText(master, contextOf('display-name', binding), name)
}

export async function openDisplayName(master: CryptoKey, binding: ProfileBinding, sealed: string): Promise<string> {
  return await unsealText(master, contextOf('display-name', binding), sealed)
}

export async function sealIcon(master: CryptoKey, binding: ProfileBinding, image: Uint8Array<ArrayBuffer>): Promise<string> {
  if (image.length === 0)
    throw new RangeError('The image is empty')
  return await seal(master, contextOf('icon', binding), pad(image, ICON_SIZE))
}

export async function openIcon(master: CryptoKey, binding: ProfileBinding, sealed: string): Promise<Uint8Array<ArrayBuffer>> {
  const padded = await unseal(master, contextOf('icon', binding), sealed)
  if (padded.length !== ICON_SIZE)
    throw new TypeError('Malformed icon')
  return unpad(padded)
}
