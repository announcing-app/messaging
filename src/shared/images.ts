export const IMAGE_TYPES = ['image/webp', 'image/jpeg'] as const
export type ImageType = typeof IMAGE_TYPES[number]

export const SEALED_IMAGE_MAX_SIZE = 1_000_000
export const SEALED_THUMBNAIL_MAX_SIZE = 64_000
export const SEALED_OVERHEAD = 29
export const IMAGE_PAGE_SIZE = 60

export const MESSAGE_OVERHEAD = 200
export const TEXT_RESERVE = 5_000_000
export const STORAGE_WARNING = 0.8
export const EXPANDED_CAPACITY = 500_000_000
export const EXPANSION_DAYS = 7
export const EXPANSION_WRITERS = 2

export interface StorageUse {
  used: number
  capacity: number
  expands: boolean
}

export interface StoredImage {
  seq: number
  id: string
  sender: string
  body: string
  sentAt: number
  size: number
}

export interface ImagesResponse {
  images: StoredImage[]
  more: boolean
}
