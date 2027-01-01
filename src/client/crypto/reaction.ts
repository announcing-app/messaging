import { utf8 } from '../../shared/base64url.ts'
import { pad, seal, unpad, unseal } from './sealed.ts'

export interface ReactionBinding {
  roomId: string
  userId: string
  messageId: string
}

const SIZE = 64
const MAX_BYTES = 40
const PICTURE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u

function contextOf(binding: ReactionBinding) {
  return {
    purpose: 'reaction',
    roomId: binding.roomId,
    id: `${binding.userId}.${binding.messageId}`,
  } as const
}

export function isReaction(text: string): boolean {
  if (!PICTURE.test(text) || utf8(text).length > MAX_BYTES)
    return false
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)
  let count = 0
  for (const _ of graphemes)
    count++
  return count === 1
}

export async function sealReaction(master: CryptoKey, binding: ReactionBinding, emoji: string): Promise<string> {
  if (!isReaction(emoji))
    throw new RangeError('A reaction is one emoji')
  return await seal(master, contextOf(binding), pad(utf8(emoji), SIZE))
}

export async function openReaction(master: CryptoKey, binding: ReactionBinding, sealed: string): Promise<string> {
  const padded = await unseal(master, contextOf(binding), sealed)
  if (padded.length !== SIZE)
    throw new TypeError('Malformed reaction')
  const emoji = new TextDecoder('utf-8', { fatal: true }).decode(unpad(padded))
  if (!isReaction(emoji))
    throw new TypeError('Malformed reaction')
  return emoji
}
