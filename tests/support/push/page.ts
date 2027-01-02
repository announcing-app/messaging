export function installSoftPush(answer: NotificationPermission): void {
  type Json = Record<string, any>

  const STORED = 'soft-push-permission'
  const bridge = (request: Json): Promise<any> => (globalThis as Json).__softPush(request)

  const permission = (): NotificationPermission => {
    try {
      return sessionStorage.getItem(STORED) as NotificationPermission | null ?? 'default'
    }
    catch {
      return 'default'
    }
  }

  const decode = (text: string): ArrayBuffer => {
    const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
    return Uint8Array.from(binary, character => character.charCodeAt(0)).buffer
  }

  const subscriptionOf = (value: Json | null): Json | null => value && {
    endpoint: value.endpoint,
    expirationTime: null,
    getKey: (name: string) => decode(value[name]),
    unsubscribe: () => bridge({ op: 'unsubscribe' }),
  }

  Object.defineProperty(Notification, 'permission', { get: permission, configurable: true })
  Notification.requestPermission = async () => {
    if (permission() === 'default')
      sessionStorage.setItem(STORED, answer)
    return permission()
  }

  PushManager.prototype.subscribe = async function (options) {
    if (permission() !== 'granted')
      throw new DOMException('Registration failed - permission denied', 'NotAllowedError')
    const key = new Uint8Array(options!.applicationServerKey as ArrayBuffer)
    return subscriptionOf(await bridge({
      op: 'subscribe',
      key: [
        ...key,
      ],
    })) as PushSubscription
  }
  PushManager.prototype.getSubscription = async () => subscriptionOf(await bridge({ op: 'get' })) as PushSubscription | null

  ServiceWorkerRegistration.prototype.getNotifications = async () => (await bridge({ op: 'shown' }) as Json[]).map(({ id }) => ({
    close: () => void bridge({ op: 'close', id }),
  })) as unknown as Notification[]
  navigator.setAppBadge = count => bridge({ op: 'badge', count })
}

export function installSoftNotifications(languages: string[]): void {
  const scope = globalThis as unknown as {
    shown: { id: number, title: string, options: NotificationOptions }[]
    badge: number | undefined
  }
  let id = 0
  scope.shown = []
  Object.defineProperty(navigator, 'languages', {
    get: () => languages,
    configurable: true,
  })
  ServiceWorkerRegistration.prototype.showNotification = async (title, options = {}) => {
    const { tag } = options
    scope.shown = scope.shown.filter(item => !tag || item.options.tag !== tag)
    scope.shown.push({ id: ++id, title, options })
  }
  navigator.setAppBadge = async (count) => {
    scope.badge = count
  }
}

export async function dispatchPush(notification: object): Promise<void> {
  const pending: Promise<unknown>[] = []
  globalThis.dispatchEvent(Object.defineProperties(new Event('push'), {
    data: { value: null },
    notification: { value: notification },
    waitUntil: {
      value: (promise: Promise<unknown>) => void pending.push(promise),
    },
  }))
  await Promise.all(pending)
}

export async function pressNotification(): Promise<string[]> {
  const scope = globalThis as unknown as {
    clients: { openWindow: (url: string) => Promise<null> }
    WindowClient: { prototype: { focus: () => Promise<void> } }
  }
  const pending: Promise<unknown>[] = []
  const done: string[] = []
  scope.clients.openWindow = async (url) => {
    done.push(`open ${url}`)
    return null
  }
  scope.WindowClient.prototype.focus = async () => void done.push('focus')
  globalThis.dispatchEvent(Object.defineProperties(new Event('notificationclick'), {
    notification: {
      value: {
        close: () => done.push('close'),
      },
    },
    waitUntil: {
      value: (promise: Promise<unknown>) => void pending.push(promise),
    },
  }))
  await Promise.all(pending)
  return done
}
