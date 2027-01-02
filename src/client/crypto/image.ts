import type { ImageType } from '../../shared/images.ts'
import type { MessageBinding } from './message.ts'
import { IMAGE_TYPES } from '../../shared/images.ts'
import { openContent, sealContent } from './message.ts'
import { sealBytes, unsealBytes } from './sealed.ts'

export interface ImageInfo {
  width: number
  height: number
  type: ImageType
}

export interface ImageContent {
  image: ImageInfo
  at: number
}

const MAX_SIDE = 10_000

function contextOf(purpose: 'image' | 'thumbnail', binding: MessageBinding) {
  return {
    purpose,
    roomId: binding.roomId,
    id: `${binding.sender}.${binding.id}`,
  }
}

function isSide(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0 && Number(value) <= MAX_SIDE
}

function isImageType(value: unknown): value is ImageType {
  return IMAGE_TYPES.includes(value as ImageType)
}

export async function sealImageInfo(master: CryptoKey, binding: MessageBinding, content: ImageContent): Promise<string> {
  const { image: { width, height, type }, at } = content
  return await sealContent(master, binding, {
    image: { width, height, type },
    at,
  })
}

export async function openImageInfo(master: CryptoKey, binding: MessageBinding, sealed: string): Promise<ImageContent> {
  const { image, at } = await openContent(master, binding, sealed)
  if (typeof image !== 'object' || image === null)
    throw new TypeError('Malformed image')
  const { width, height, type } = image as Partial<Record<keyof ImageInfo, unknown>>
  if (!isSide(width) || !isSide(height) || !isImageType(type))
    throw new TypeError('Malformed image')
  return {
    image: { width, height, type },
    at,
  }
}

export async function sealImage(master: CryptoKey, purpose: 'image' | 'thumbnail', binding: MessageBinding, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return await sealBytes(master, contextOf(purpose, binding), data)
}

export async function openImage(master: CryptoKey, purpose: 'image' | 'thumbnail', binding: MessageBinding, sealed: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return await unsealBytes(master, contextOf(purpose, binding), sealed)
}
