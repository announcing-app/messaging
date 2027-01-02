import type { MemberStatus } from './api.ts'

export const MESSAGE_ID_PATTERN = /^[\w-]{22}$/
export const MESSAGE_TEXT_MAX_LENGTH = 5000
export const SEALED_MESSAGE_MAX_LENGTH = 90_000
export const SEALED_MESSAGE_PATTERN = /^[\w-]{40,90000}$/
export const SEALED_REACTION_PATTERN = /^[\w-]{124}$/
export const HISTORY_PAGE_SIZE = 50
export const SYNC_LIMIT = 200
export const SOCKET_FRAME_MAX_LENGTH = 100_000
export const SOCKETS_PER_MEMBER = 10
export const SOCKET_PING = 'ping'
export const SOCKET_PONG = 'pong'

export const CLOSE_NOT_ENTERED = 4401
export const CLOSE_REPLACED = 4409

export const SYSTEM_KINDS = [
  'joined',
  'left',
  'suspended',
  'admin_added',
  'admin_removed',
] as const
export type SystemKind = typeof SYSTEM_KINDS[number]
export type ContentKind = 'text' | 'image'
export type MessageKind = ContentKind | SystemKind

export interface ChatMessage {
  seq: number
  id: string
  sender: string | null
  kind: MessageKind
  body: string | null
  target: string | null
  reactions: Reaction[]
  sentAt: number
  rev: number
  deleted: 'sender' | 'admin' | null
}

export interface Reaction {
  userId: string
  body: string
}

export interface ChatMember {
  userId: string
  name: string | null
  displayName: string | null
  icon: number | null
  admin: boolean
  status: MemberStatus
}

export type RejectReason = 'invalid' | 'duplicate' | 'storage_full'
export type CloseReason = 'not_entered' | 'replaced'

export type ClientFrame =
  | { t: 'send', id: string, body: string, preview?: string }
  | { t: 'history', before: number }
  | { t: 'read', seq: number }
  | { t: 'react', id: string, body: string | null }

export type ServerFrame =
  | {
    t: 'hello'
    userId: string
    rev: number
    reset: boolean
    messages: ChatMessage[]
    more: boolean
    readSeq: number
    unread: number
    members: ChatMember[]
  }
  | { t: 'message', message: ChatMessage }
  | { t: 'history', before: number, messages: ChatMessage[], more: boolean }
  | { t: 'read', seq: number }
  | { t: 'members', members: ChatMember[] }
  | { t: 'rejected', id: string, reason: RejectReason }
  | { t: 'closed', reason: CloseReason }

export function isContent(kind: string): kind is ContentKind {
  return kind === 'text' || kind === 'image'
}

export function isMessageId(value: unknown): value is string {
  return typeof value === 'string' && MESSAGE_ID_PATTERN.test(value)
}
