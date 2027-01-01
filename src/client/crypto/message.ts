import { utf8 } from '../../shared/base64url.ts'
import { MESSAGE_TEXT_MAX_LENGTH } from '../../shared/chat.ts'
import { pad, seal, unpad, unseal } from './sealed.ts'

export interface MessageBinding {
  roomId: string
  sender: string
  id: string
}

export interface MessageContent {
  text: string
}

const BLOCK = 64

function contextOf(binding: MessageBinding) {
  return {
    purpose: 'message',
    roomId: binding.roomId,
    id: `${binding.sender}.${binding.id}`,
  } as const
}

export function textLength(text: string): number {
  let length = 0
  for (const _ of text)
    length++
  return length
}

export function normalizeMessageText(input: string): string | undefined {
  const text = input.normalize('NFC').replace(/\r\n?/g, '\n').trim()
  const length = textLength(text)
  return length > 0 && length <= MESSAGE_TEXT_MAX_LENGTH
    ? text
    : undefined
}

export async function sealContent(master: CryptoKey, binding: MessageBinding, content: object): Promise<string> {
  const bytes = utf8(JSON.stringify(content))
  const size = (Math.floor(bytes.length / BLOCK) + 1) * BLOCK
  return await seal(master, contextOf(binding), pad(bytes, size))
}

export async function openContent(master: CryptoKey, binding: MessageBinding, sealed: string): Promise<Record<string, unknown>> {
  const padded = await unseal(master, contextOf(binding), sealed)
  if (padded.length === 0 || padded.length % BLOCK !== 0)
    throw new TypeError('Malformed message')
  const content: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(unpad(padded)))
  if (typeof content !== 'object' || content === null)
    throw new TypeError('Malformed message')
  return content as Record<string, unknown>
}

export async function sealMessage(master: CryptoKey, binding: MessageBinding, content: MessageContent): Promise<string> {
  return await sealContent(master, binding, { text: content.text })
}

export async function openMessage(master: CryptoKey, binding: MessageBinding, sealed: string): Promise<MessageContent> {
  const { text } = await openContent(master, binding, sealed)
  if (typeof text !== 'string')
    throw new TypeError('Malformed message')
  return { text }
}
