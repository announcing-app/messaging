import type { PushData, PushMessage } from '../shared/push.ts'
import { deletionTime } from '../shared/lifetime.ts'
import { announcementOf } from './lib/announcement.ts'
import { deletionText } from './lib/deletion.ts'
import { loadMasterKey } from './lib/keystore.ts'
import { savePush } from './lib/push.ts'
import { m } from './paraglide/messages.js'

declare const self: ServiceWorkerGlobalScope

interface Proposal {
  title: string
  body: string
  data: PushData | null
}

interface AnyPushEvent extends PushEvent {
  readonly notification?: Notification | null
}

const TAG = 'messages'
const OPENING_LIMIT = 3000

function proposalOf(event: AnyPushEvent): Proposal {
  const unknown = {
    title: m.app_name(),
    body: m.push_fallback(),
    data: null,
  }
  if (event.notification)
    return event.notification
  try {
    return (event.data?.json() as PushMessage | undefined)?.notification ?? unknown
  }
  catch {
    return unknown
  }
}

async function opened(data: PushData): Promise<string | undefined> {
  if (data.sender === null)
    return deletionText(data.kind, deletionTime(data.kind, data.sentAt))
  const stored = await loadMasterKey()
  return stored && await announcementOf(stored.key, data)
}

function afterLimit(): Promise<undefined> {
  return new Promise(resolve => setTimeout(resolve, OPENING_LIMIT))
}

async function announce(event: AnyPushEvent): Promise<void> {
  const { title, body, data } = proposalOf(event)
  const text = data && await Promise.race([
    opened(data).catch(() => undefined),
    afterLimit(),
  ])
  await self.registration.showNotification(title, {
    body: text ?? body,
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
