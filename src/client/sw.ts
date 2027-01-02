import type { PushData, PushMessage } from '../shared/push.ts'
import { normalizeRoomName } from '../shared/api.ts'
import { deletionTime } from '../shared/lifetime.ts'
import { announcementOf } from './lib/announcement.ts'
import { deletionText } from './lib/deletion.ts'
import { loadMasterKey, loadRoomName } from './lib/keystore.ts'
import { savePush } from './lib/push.ts'
import { m } from './paraglide/messages.js'

declare const self: ServiceWorkerGlobalScope

interface AnyPushEvent extends PushEvent {
  readonly notification?: Notification | null
}

const TAG = 'messages'
const OPENING_LIMIT = 3000

function proposalOf(event: AnyPushEvent): { title?: string, data?: PushData | null } {
  if (event.notification)
    return event.notification
  try {
    return (event.data?.json() as PushMessage | undefined)?.notification ?? {}
  }
  catch {
    return {}
  }
}

async function opened(data: PushData): Promise<string | undefined> {
  if (data.sender === null)
    return deletionText(data.kind, deletionTime(data.kind, data.sentAt))
  const key = await loadMasterKey(data.roomId)
  return key && await announcementOf(key, data)
}

async function inTime<T>(work: Promise<T | undefined>): Promise<T | undefined> {
  return await Promise.race([
    work.catch(() => undefined),
    new Promise<undefined>(resolve => setTimeout(resolve, OPENING_LIMIT)),
  ])
}

async function announce(event: AnyPushEvent): Promise<void> {
  const { title, data } = proposalOf(event)
  const [roomName, text] = await Promise.all([
    inTime(loadRoomName()),
    data && inTime(opened(data)),
  ])
  await self.registration.showNotification(roomName ?? normalizeRoomName(title) ?? m.app_name(), {
    body: text ?? m.push_fallback(),
    tag: TAG,
    renotify: true,
    icon: '/icon-192.png',
    badge: '/badge-96.png',
    ...(event.notification
      ? { navigate: self.registration.scope }
      : {}),
  } as NotificationOptions)
  if (data && 'setAppBadge' in navigator)
    await navigator.setAppBadge(data.unread).catch(() => {})
}

async function openRoom(): Promise<void> {
  const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  if (open)
    await open.focus()
  else
    await self.clients.openWindow('/')
}

self.addEventListener('install', () => void self.skipWaiting())

self.addEventListener('push', event => event.waitUntil(announce(event)))

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(openRoom())
})

self.addEventListener('pushsubscriptionchange', event => (event as ExtendableEvent).waitUntil(savePush(self.registration, m.push_fallback())))
