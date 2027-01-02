import { m } from '../paraglide/messages.js'
import serviceWorker from '../sw.ts?worker&url'
import { ApiError } from './api.ts'
import { embeddedWayOut } from './embedded.ts'
import { removePush, savePush } from './push.ts'

export type NotificationState = 'on' | 'off' | 'blocked' | 'needs_home_screen' | 'unsupported'

const DECLINED = 'notifications-declined'

function supported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

export function inBrowserOfIos(): boolean {
  return 'standalone' in navigator
    && navigator.standalone === false
    && navigator.maxTouchPoints > 1
    && embeddedWayOut() === undefined
}

async function registered(): Promise<ServiceWorkerRegistration | undefined> {
  return 'serviceWorker' in navigator
    ? await navigator.serviceWorker.getRegistration()
    : undefined
}

function started(registration: ServiceWorkerRegistration): Promise<void> {
  const worker = registration.installing ?? registration.waiting
  return new Promise((resolve, reject) => {
    function check() {
      if (registration.active)
        resolve()
      else if (!worker || worker.state === 'redundant')
        reject(new Error('The service worker did not start'))
    }
    worker?.addEventListener('statechange', check)
    check()
  })
}

async function register(): Promise<ServiceWorkerRegistration> {
  const registration = await navigator.serviceWorker.register(serviceWorker, {
    scope: '/',
    type: import.meta.env.DEV
      ? 'module'
      : 'classic',
    updateViaCache: 'none',
  })
  await started(registration)
  return registration
}

function isLasting(error: unknown): boolean {
  return error instanceof DOMException || (error instanceof ApiError && error.status < 500)
}

export function offerDeclined(): boolean {
  return localStorage.getItem(DECLINED) !== null
}

export function declineOffer(): void {
  localStorage.setItem(DECLINED, 'yes')
}

export async function resumeNotifications(): Promise<NotificationState> {
  if (!supported()) {
    return inBrowserOfIos()
      ? 'needs_home_screen'
      : 'unsupported'
  }
  if (Notification.permission === 'denied')
    return 'blocked'
  const registration = await registered()
  if (!registration || Notification.permission !== 'granted')
    return 'off'
  try {
    await savePush(registration, m.push_fallback())
  }
  catch (error) {
    console.error(error)
    if (isLasting(error))
      return 'off'
  }
  return 'on'
}

export async function turnOnNotifications(): Promise<NotificationState> {
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') {
    return permission === 'denied'
      ? 'blocked'
      : 'off'
  }
  const registration = await register()
  try {
    await savePush(registration, m.push_fallback())
    return 'on'
  }
  catch (error) {
    await forgetNotifications()
    throw error
  }
}

export async function turnOffNotifications(): Promise<NotificationState> {
  await removePush()
  await forgetNotifications()
  declineOffer()
  return 'off'
}

export async function forgetNotifications(): Promise<void> {
  await showUnread(0)
  const registration = await registered()
  const subscription = await registration?.pushManager?.getSubscription()
  await subscription?.unsubscribe()
  await registration?.unregister()
}

export async function showUnread(count: number): Promise<void> {
  if ('setAppBadge' in navigator)
    await navigator.setAppBadge(count).catch(() => {})
  if (count > 0)
    return
  const registration = await registered()
  for (const notification of await registration?.getNotifications() ?? [])
    notification.close()
}
