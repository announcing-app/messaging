import type { ImageType } from '../../shared/images.ts'
import { checkImage } from './image-header.ts'

async function longerSide(image: Blob): Promise<number> {
  const element = new Image()
  const url = URL.createObjectURL(image)
  try {
    await new Promise((resolve, reject) => {
      element.onload = resolve
      element.onerror = () => reject(new TypeError('This image cannot be shown'))
      element.src = url
    })
    return Math.max(element.naturalWidth, element.naturalHeight)
  }
  finally {
    URL.revokeObjectURL(url)
  }
}

export async function safeImage(bytes: Uint8Array<ArrayBuffer>, type: ImageType, side: number): Promise<Blob> {
  const image = new Blob(checkImage(bytes, type, side), { type })
  if (await longerSide(image) > side)
    throw new TypeError('This image is larger than it says')
  return image
}
