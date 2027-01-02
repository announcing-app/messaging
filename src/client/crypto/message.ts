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
  at: number
}

const BLOCK = 64
const LATEST_TIME = 8.64e15

export function isTime(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0 && Number(value) <= LATEST_TIME
}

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

function hasMessageLength(text: string): boolean {
  return text.length > 0 && text.length <= 2 * MESSAGE_TEXT_MAX_LENGTH && textLength(text) <= MESSAGE_TEXT_MAX_LENGTH
}

export function normalizeMessageText(input: string): string | undefined {
  const text = input.normalize('NFC').replace(/\r\n?/g, '\n').trim()
  return hasMessageLength(text)
    ? text
    : undefined
}

export async function sealContent(master: CryptoKey, binding: MessageBinding, content: Record<string, unknown> & { at: number }): Promise<string> {
  const bytes = utf8(JSON.stringify(content))
  const size = (Math.floor(bytes.length / BLOCK) + 1) * BLOCK
  return await seal(master, contextOf(binding), pad(bytes, size))
}

export async function openContent(master: CryptoKey, binding: MessageBinding, sealed: string): Promise<Record<string, unknown> & { at: number }> {
  const padded = await unseal(master, contextOf(binding), sealed)
  if (padded.length === 0 || padded.length % BLOCK !== 0)
    throw new TypeError('Malformed message')
  const content: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(unpad(padded)))
  if (typeof content !== 'object' || content === null || !('at' in content) || !isTime(content.at))
    throw new TypeError('Malformed message')
  return { ...content, at: content.at }
}

export async function sealMessage(master: CryptoKey, binding: MessageBinding, content: MessageContent): Promise<string> {
  return await sealContent(master, binding, { text: content.text, at: content.at })
}

export async function openMessage(master: CryptoKey, binding: MessageBinding, sealed: string): Promise<MessageContent> {
  const { text, at } = await openContent(master, binding, sealed)
  if (typeof text !== 'string' || !hasMessageLength(text))
    throw new TypeError('Malformed message')
  return { text, at }
}
