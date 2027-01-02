import type { MessageBinding } from './message.ts'
import { PREVIEW_MAX_LENGTH } from '../../shared/push.ts'
import { textLength } from './message.ts'
import { sealText, unsealText } from './sealed.ts'

const ELLIPSIS = '\u2026'
const LINE_BREAK = /[\p{Cc}\u2028\u2029]/u

function contextOf(binding: MessageBinding) {
  return {
    purpose: 'preview',
    roomId: binding.roomId,
    id: `${binding.sender}.${binding.id}`,
  } as const
}

export function previewOf(text: string): string {
  const line = text.replace(/\s+/gu, ' ').trim()
  if (textLength(line) <= PREVIEW_MAX_LENGTH)
    return line
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(line)
  let preview = ''
  let length = 0
  for (const { segment } of graphemes) {
    length += textLength(segment)
    if (length >= PREVIEW_MAX_LENGTH)
      break
    preview += segment
  }
  return `${preview.trimEnd()}${ELLIPSIS}`
}

export async function sealPreview(master: CryptoKey, binding: MessageBinding, text: string): Promise<string> {
  return await sealText(master, contextOf(binding), previewOf(text))
}

export async function openPreview(master: CryptoKey, binding: MessageBinding, sealed: string): Promise<string> {
  const text = await unsealText(master, contextOf(binding), sealed)
  if (textLength(text) > PREVIEW_MAX_LENGTH || LINE_BREAK.test(text))
    throw new TypeError('Malformed preview')
  return text
}
