import type { PushKeyResponse, SavePushRequest } from '../../shared/push.ts'
import { fromBase64Url, toBase64Url } from '../../shared/base64url.ts'
import { errorCode, get, post } from './api.ts'

const PUSH_PATH = '/api/room/push'

async function subscribe(registration: ServiceWorkerRegistration): Promise<PushSubscription> {
  const { publicKey } = await get<PushKeyResponse>(PUSH_PATH)
  return await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: fromBase64Url(publicKey),
  })
}

function keyOf(subscription: PushSubscription, name: PushEncryptionKeyName): string {
  const key = subscription.getKey(name)
  if (!key)
    throw new Error('The subscription has no keys')
  return toBase64Url(key)
}

async function save(subscription: PushSubscription, fallback: string): Promise<void> {
  const body: SavePushRequest = {
    endpoint: subscription.endpoint,
    p256dh: keyOf(subscription, 'p256dh'),
    auth: keyOf(subscription, 'auth'),
    fallback,
  }
  await post(PUSH_PATH, body)
}

export async function savePush(registration: ServiceWorkerRegistration, fallback: string): Promise<void> {
  const existing = await registration.pushManager.getSubscription()
  try {
    await save(existing ?? await subscribe(registration), fallback)
  }
  catch (error) {
    if (!existing || errorCode(error) !== 'push_expired')
      throw error
    await existing.unsubscribe()
    await save(await subscribe(registration), fallback)
  }
}

export async function removePush(): Promise<void> {
  await post(`${PUSH_PATH}/remove`)
}
