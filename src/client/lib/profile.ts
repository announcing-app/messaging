import type { IconResponse, ProfileRequest, ProfileResponse } from '../../shared/api.ts'
import type { ProfileBinding } from '../crypto/profile.ts'
import { ICON_SIZE } from '../../shared/api.ts'
import { openIcon } from '../crypto/profile.ts'
import { get, post } from './api.ts'
import { checkImage } from './image-header.ts'

const ICON_PIXELS = 128
const QUALITIES = [0.85, 0.7, 0.5, 0.3]

export async function fetchProfile(): Promise<ProfileResponse> {
  return await get<ProfileResponse>('/api/room/profile')
}

export async function saveProfile(profile: ProfileRequest): Promise<void> {
  await post('/api/room/profile', profile)
}

export async function fetchIcon(userId: string): Promise<IconResponse> {
  return await get<IconResponse>(`/api/room/icons/${userId}`)
}

export async function makeIcon(file: Blob): Promise<Uint8Array<ArrayBuffer>> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  try {
    const side = Math.min(bitmap.width, bitmap.height)
    const canvas = document.createElement('canvas')
    canvas.width = ICON_PIXELS
    canvas.height = ICON_PIXELS
    const context = canvas.getContext('2d')
    if (!context)
      throw new Error('The canvas is unavailable')
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, ICON_PIXELS, ICON_PIXELS)
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, ICON_PIXELS, ICON_PIXELS)
    for (const quality of QUALITIES) {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
      if (blob && blob.size > 0 && blob.size < ICON_SIZE)
        return new Uint8Array(await blob.arrayBuffer())
    }
    throw new RangeError('The picture does not fit')
  }
  finally {
    bitmap.close()
  }
}

export async function openPortrait(key: CryptoKey, binding: ProfileBinding, sealed: string): Promise<Uint8Array<ArrayBuffer>> {
  const image = await openIcon(key, binding, sealed)
  checkImage(image, 'image/jpeg', ICON_PIXELS)
  return image
}

export function iconUrl(image: Uint8Array<ArrayBuffer>): string {
  return URL.createObjectURL(new Blob([image], { type: 'image/jpeg' }))
}
