import type { ContentKind, DeletionNotice } from './chat.ts'

export const PUSH_ENDPOINT_MAX_LENGTH = 2048
export const PUSH_P256DH_PATTERN = /^B[\w-]{86}$/
export const PUSH_AUTH_PATTERN = /^[\w-]{22}$/
export const PUSH_FALLBACK_MAX_LENGTH = 100
export const PREVIEW_MAX_LENGTH = 100
export const SEALED_PREVIEW_PATTERN = /^[\w-]{574}$/

export interface PushKeyResponse {
  publicKey: string
}

export interface SavePushRequest {
  endpoint: string
  p256dh: string
  auth: string
  fallback: string
}

interface PushSubject {
  roomId: string
  id: string
  sentAt: number
  unread: number
}

export interface ContentPush extends PushSubject {
  kind: ContentKind
  preview: string | null
  sender: {
    userId: string
    name: string | null
    displayName: string | null
  }
}

export interface DeletionPush extends PushSubject {
  kind: DeletionNotice
  preview: null
  sender: null
}

export type PushData = ContentPush | DeletionPush

export interface PushMessage {
  web_push: 8030
  mutable: true
  app_badge: number
  notification: {
    title: string
    body: string
    navigate: string
    data: PushData
  }
}

export function isPushEndpoint(value: unknown, hosts: readonly string[]): value is string {
  if (typeof value !== 'string' || value.length > PUSH_ENDPOINT_MAX_LENGTH)
    return false
  let url: URL
  try {
    url = new URL(value)
  }
  catch {
    return false
  }
  const secure = url.protocol === 'https:' && url.port === ''
  const local = url.protocol === 'http:' && url.hostname === '127.0.0.1'
  if (url.username || url.password || !(secure || local))
    return false
  return hosts.some(host => host.startsWith('*.')
    ? url.hostname.endsWith(host.slice(1))
    : url.hostname === host)
}
