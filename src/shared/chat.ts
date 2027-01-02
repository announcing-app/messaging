import type { MemberStatus } from './api.ts'

export const MESSAGE_ID_PATTERN = /^[\w-]{22}$/
export const MESSAGE_TEXT_MAX_LENGTH = 5000
export const SEALED_MESSAGE_MAX_LENGTH = 90_000
export const SEALED_MESSAGE_PATTERN = /^[\w-]{40,90000}$/
export const SEALED_REACTION_PATTERN = /^[\w-]{124}$/
export const HISTORY_PAGE_SIZE = 50
export const HISTORY_PAGE_LENGTH = 300_000
export const SYNC_LIMIT = 200
export const SYNC_LENGTH = 1_000_000
export const SOCKET_FRAME_MAX_LENGTH = 100_000
export const SOCKETS_PER_MEMBER = 10
export const SOCKET_PING = 'ping'
export const SOCKET_PONG = 'pong'

export const CLOSE_CODES = {
  not_entered: 4401,
  replaced: 4409,
  deleted: 4410,
  moved: 4421,
  slow_down: 1013,
} as const
export type CloseReason = keyof typeof CLOSE_CODES
export type EndReason = Exclude<CloseReason, 'slow_down'>

export const DELETION_NOTICES = ['unjoined', 'idle'] as const
export type DeletionNotice = typeof DELETION_NOTICES[number]
export const SYSTEM_KINDS = [
  'joined',
  'returned',
  'left',
  'suspended',
  'admin_added',
  'admin_removed',
  'renamed',
  ...DELETION_NOTICES,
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
  name: string
  displayName: string | null
  icon: number | null
  admin: boolean
  status: MemberStatus
}

export type RejectReason = 'invalid' | 'duplicate' | 'storage_full' | 'unavailable'

export type ClientFrame =
  | { t: 'send', id: string, body: string, preview?: string }
  | { t: 'history', before: number }
  | { t: 'read', seq: number }
  | { t: 'react', id: string, body: string | null }

export type ServerFrame =
  | {
    t: 'hello'
    build: string
    userId: string
    roomName: string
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
  | { t: 'room', name: string }
  | { t: 'rejected', id: string, reason: RejectReason }
  | { t: 'closed', reason: CloseReason }

export function isContent(kind: string): kind is ContentKind {
  return kind === 'text' || kind === 'image'
}

export function isDeletionNotice(kind: string): kind is DeletionNotice {
  return (DELETION_NOTICES as readonly string[]).includes(kind)
}

export function isMessageId(value: unknown): value is string {
  return typeof value === 'string' && MESSAGE_ID_PATTERN.test(value)
}
