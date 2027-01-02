import type { PushData, PushMessage } from '../shared/push.ts'
import { announcementOf } from './lib/announcement.ts'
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

async function announce(event: AnyPushEvent): Promise<void> {
  const { title, body, data } = proposalOf(event)
  let text = body
  try {
    const stored = await loadMasterKey()
    if (stored && data)
      text = await announcementOf(stored.key, data)
  }
  catch {}
  await self.registration.showNotification(title, {
    body: text,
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
