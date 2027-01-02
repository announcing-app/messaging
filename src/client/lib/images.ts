import type { ImagesResponse, ImageType } from '../../shared/images.ts'
import type { ImageInfo } from '../crypto/image.ts'
import type { MessageBinding } from '../crypto/message.ts'
import { SEALED_IMAGE_MAX_SIZE, SEALED_OVERHEAD, SEALED_THUMBNAIL_MAX_SIZE } from '../../shared/images.ts'
import { openImage, sealImage, sealImageInfo } from '../crypto/image.ts'
import { sealPreview } from '../crypto/preview.ts'
import { get, getBytes, postForm } from './api.ts'
import { checkImage } from './image-header.ts'
import { loadMasterKey } from './keystore.ts'

const IMAGE_SIDE = 2048
const THUMBNAIL_SIDE = 480
const IMAGES_PATH = '/api/room/images'
const UPLOAD_TIMEOUT = 120_000

type Bytes = Uint8Array<ArrayBuffer>

export interface Picture {
  id: string
  sender: string
  type: ImageType
}

interface Size {
  width: number
  height: number
}

export interface PreparedImage {
  info: ImageInfo
  image: Blob
  thumbnail: Blob
}

export interface SealedImage {
  body: string
  preview: string
  image: Bytes
  thumbnail: Bytes
}

export type Encode = (size: Size, quality: number) => Promise<Blob>

export function fitWithin(size: Size, side: number): Size {
  const scale = Math.min(1, side / Math.max(size.width, size.height))
  return {
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
  }
}

export async function encodeWithin(source: Size, side: number, limit: number, encode: Encode): Promise<{ size: Size, blob: Blob }> {
  for (const scale of [1, 0.75, 0.5, 0.35]) {
    const size = fitWithin(source, side * scale)
    for (const quality of [0.85, 0.75, 0.6]) {
      const blob = await encode(size, quality)
      if (blob.size <= limit)
        return { size, blob }
    }
  }
  throw new RangeError('The image does not fit')
}

async function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob> {
  return await new Promise((resolve, reject) => canvas.toBlob(blob => blob && blob.size > 0
    ? resolve(blob)
    : reject(new Error('The canvas could not be encoded')), type, quality))
}

function draw(source: CanvasImageSource, size: Size): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const context = canvas.getContext('2d')
  if (!context)
    throw new Error('The canvas is unavailable')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, size.width, size.height)
  context.imageSmoothingQuality = 'high'
  context.drawImage(source, 0, 0, size.width, size.height)
  return canvas
}

let writable: Promise<ImageType> | undefined

async function writableType(): Promise<ImageType> {
  const blob = await toBlob(document.createElement('canvas'), 'image/webp', 0.8)
  return blob.type === 'image/webp'
    ? 'image/webp'
    : 'image/jpeg'
}

export async function prepareImage(file: Blob): Promise<PreparedImage> {
  writable ??= writableType()
  const type = await writable
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  try {
    const source = { width: bitmap.width, height: bitmap.height }
    let canvas: HTMLCanvasElement | undefined
    const encode: Encode = async (size, quality) => {
      if (canvas?.width !== size.width || canvas.height !== size.height)
        canvas = draw(bitmap, size)
      return await toBlob(canvas, type, quality)
    }
    const image = await encodeWithin(source, IMAGE_SIDE, SEALED_IMAGE_MAX_SIZE - SEALED_OVERHEAD, encode)
    const thumbnail = await encodeWithin(source, THUMBNAIL_SIDE, SEALED_THUMBNAIL_MAX_SIZE - SEALED_OVERHEAD, encode)
    return {
      info: { ...image.size, type },
      image: image.blob,
      thumbnail: thumbnail.blob,
    }
  }
  finally {
    bitmap.close()
  }
}

async function bytesOf(blob: Blob): Promise<Bytes> {
  return new Uint8Array(await blob.arrayBuffer())
}

export async function sealPrepared(key: CryptoKey, binding: MessageBinding, prepared: PreparedImage, at: number): Promise<SealedImage> {
  return {
    body: await sealImageInfo(key, binding, { image: prepared.info, at }),
    preview: await sealPreview(key, binding, ''),
    image: await sealImage(key, 'image', binding, await bytesOf(prepared.image)),
    thumbnail: await sealImage(key, 'thumbnail', binding, await bytesOf(prepared.thumbnail)),
  }
}

export async function sendImage(id: string, sealed: SealedImage): Promise<void> {
  const form = new FormData()
  form.set('id', id)
  form.set('body', sealed.body)
  form.set('preview', sealed.preview)
  form.set('thumbnail', new Blob([sealed.thumbnail]))
  form.set('image', new Blob([sealed.image]))
  await postForm(IMAGES_PATH, form, AbortSignal.timeout(UPLOAD_TIMEOUT))
}

export async function fetchImages(before?: number): Promise<ImagesResponse> {
  return await get<ImagesResponse>(before === undefined
    ? IMAGES_PATH
    : `${IMAGES_PATH}?before=${before}`)
}

export async function openPicture(roomId: string, purpose: 'image' | 'thumbnail', picture: Picture): Promise<Blob> {
  const { id, sender, type } = picture
  const key = await loadMasterKey(roomId)
  if (!key)
    throw new Error('The room key is not on this device')
  const sealed = await getBytes(purpose === 'image'
    ? `${IMAGES_PATH}/${id}`
    : `${IMAGES_PATH}/${id}/thumbnail`)
  const image = await openImage(key, purpose, { roomId, sender, id }, sealed)
  checkImage(image, type, purpose === 'image'
    ? IMAGE_SIDE
    : THUMBNAIL_SIDE)
  return new Blob([image], { type })
}
