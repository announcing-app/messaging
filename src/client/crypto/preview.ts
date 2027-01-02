import type { MessageBinding, MessageContent } from './message.ts'
import { utf8 } from '../../shared/base64url.ts'
import { PREVIEW_MAX_LENGTH } from '../../shared/push.ts'
import { isTime, textLength } from './message.ts'
import { LONGEST_CHARACTER, pad, seal, unpad, unseal } from './sealed.ts'

const ELLIPSIS = '\u2026'
const LINE_BREAK = /[\p{Cc}\u2028\u2029]/u
const TIME_LENGTH = 8
const TEXT_SIZE = PREVIEW_MAX_LENGTH * LONGEST_CHARACTER + 1

function contextOf(binding: MessageBinding) {
  return {
    purpose: 'preview',
    roomId: binding.roomId,
    id: `${binding.sender}.${binding.id}`,
  } as const
}

export function previewOf(text: string): string {
  const line = text.replace(/[\s\p{Cc}]+/gu, ' ').trim()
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

export async function sealPreview(master: CryptoKey, binding: MessageBinding, { text, at }: MessageContent): Promise<string> {
  const bytes = new Uint8Array(TIME_LENGTH + TEXT_SIZE)
  new DataView(bytes.buffer).setBigUint64(0, BigInt(at))
  bytes.set(pad(utf8(previewOf(text)), TEXT_SIZE), TIME_LENGTH)
  return await seal(master, contextOf(binding), bytes)
}

export async function openPreview(master: CryptoKey, binding: MessageBinding, sealed: string): Promise<MessageContent> {
  const bytes = await unseal(master, contextOf(binding), sealed)
  if (bytes.length !== TIME_LENGTH + TEXT_SIZE)
    throw new TypeError('Malformed preview')
  const at = Number(new DataView(bytes.buffer, bytes.byteOffset).getBigUint64(0))
  const text = new TextDecoder('utf-8', { fatal: true }).decode(unpad(bytes.subarray(TIME_LENGTH)))
  if (!isTime(at) || textLength(text) > PREVIEW_MAX_LENGTH || LINE_BREAK.test(text))
    throw new TypeError('Malformed preview')
  return { text, at }
}
