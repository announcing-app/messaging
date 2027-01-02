import { afterEach, describe, expect, it, vi } from 'vitest'
import { savePush } from '../../src/client/lib/push.ts'
import { toBase64Url } from '../../src/shared/base64url.ts'

const PUBLIC_KEY = toBase64Url(new Uint8Array(65).fill(4))

interface Call {
  method: string
  body: { endpoint?: string, fallback?: string } | undefined
}

function browser(endpoint: string | undefined, refusals: number[] = []) {
  const calls: Call[] = []
  let current = endpoint
  let made = 0
  const subscription = () => current === undefined
    ? null
    : {
        endpoint: current,
        getKey: (name: string) => new Uint8Array(name === 'auth'
          ? 16
          : 65).buffer,
        unsubscribe: async () => {
          current = undefined
          return true
        },
      }
  vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    calls.push({
      method,
      body: init?.body
        ? JSON.parse(init.body as string) as Call['body']
        : undefined,
    })
    const status = method === 'POST'
      ? refusals.shift()
      : undefined
    return status
      ? Response.json({
          error: status === 409
            ? 'push_expired'
            : 'unavailable',
        }, { status })
      : Response.json({ publicKey: PUBLIC_KEY })
  })
  const registration = {
    pushManager: {
      getSubscription: async () => subscription(),
      subscribe: async (options: PushSubscriptionOptionsInit) => {
        expect(options).toEqual({
          userVisibleOnly: true,
          applicationServerKey: new Uint8Array(65).fill(4),
        })
        current = `https://push.example/${++made}`
        return subscription()
      },
    },
  } as unknown as ServiceWorkerRegistration
  return {
    calls,
    save: () => savePush(registration, 'New message'),
    sent: () => calls.filter(call => call.method === 'POST').map(call => call.body?.endpoint),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('registering this browser for notifications', () => {
  it('subscribes with the key of the room, and hands over what the server needs', async () => {
    const { calls, save } = browser(undefined)
    await save()
    expect(calls).toEqual([
      { method: 'GET', body: undefined },
      {
        method: 'POST',
        body: {
          endpoint: 'https://push.example/1',
          p256dh: toBase64Url(new Uint8Array(65)),
          auth: toBase64Url(new Uint8Array(16)),
          fallback: 'New message',
        },
      },
    ])
  })

  it('repeats an existing subscription without asking for the key', async () => {
    const { calls, save, sent } = browser('https://push.example/old')
    await save()
    expect(calls).toHaveLength(1)
    expect(sent()).toEqual(['https://push.example/old'])
  })

  it('replaces a subscription that the push service has dropped', async () => {
    const { save, sent } = browser('https://push.example/old', [409])
    await save()
    expect(sent()).toEqual(['https://push.example/old', 'https://push.example/1'])
  })

  it('reports any other problem, and does not try for ever', async () => {
    const offline = browser('https://push.example/old', [503])
    await expect(offline.save()).rejects.toThrow('503')
    expect(offline.sent()).toHaveLength(1)
    const broken = browser(undefined, [409, 409])
    await expect(broken.save()).rejects.toThrow('409')
    expect(broken.sent()).toHaveLength(1)
  })
})
