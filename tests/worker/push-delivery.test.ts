import type { PushMessage } from '../../src/shared/push.ts'
import type { PushSecrets } from '../../src/worker/push/encrypt.ts'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fromBase64Url, randomToken, toBase64Url, utf8 } from '../../src/shared/base64url.ts'
import { LOCAL_PUSH_HOST } from '../../src/shared/local.ts'
import { isPushEndpoint } from '../../src/shared/push.ts'
import { deliver, PUSH_PADDED_SIZE } from '../../src/worker/push/deliver.ts'
import { encryptPush } from '../../src/worker/push/encrypt.ts'
import { newVapidKeys, vapidHeader } from '../../src/worker/push/vapid.ts'
import { SoftPushService } from '../support/push/core.ts'

const SUBJECT = 'https://app.localhost'
const HEADER_AND_TAG = 86 + 16

function pushMessage(body = 'New message'): PushMessage {
  return {
    web_push: 8030,
    mutable: true,
    app_badge: 1,
    notification: {
      title: 'Room',
      body,
      navigate: 'https://k7m2p9xq.app.localhost/',
      data: {
        roomId: 'k7m2p9xq',
        id: randomToken(16),
        kind: 'text',
        sentAt: 0,
        preview: null,
        sender: {
          userId: randomToken(16),
          name: 'n'.repeat(254),
          displayName: null,
        },
        unread: 1,
      },
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('encrypting a push message', () => {
  it('reproduces the example of RFC 8291', async () => {
    const publicKey = fromBase64Url('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8')
    const algorithm = { name: 'ECDH', namedCurve: 'P-256' }
    const secrets: PushSecrets = {
      salt: fromBase64Url('DGv6ra1nlYgDCS1FRnbzlw'),
      keyPair: {
        publicKey: await crypto.subtle.importKey('raw', publicKey, algorithm, true, []),
        privateKey: await crypto.subtle.importKey('jwk', {
          kty: 'EC',
          crv: 'P-256',
          d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
          x: toBase64Url(publicKey.subarray(1, 33)),
          y: toBase64Url(publicKey.subarray(33)),
        }, algorithm, false, ['deriveBits']),
      },
    }
    const body = await encryptPush(utf8('When I grow up, I want to be a watermelon'), {
      p256dh: fromBase64Url('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'),
      auth: fromBase64Url('BTBZMqHH6r4Tts7J_aSIgg'),
    }, undefined, secrets)
    expect(toBase64Url(body)).toBe([
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml',
      'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT',
      'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    ].join(''))
  })

  it('has a new salt and key each time, and refuses what does not fit', async () => {
    const service = new SoftPushService()
    const { p256dh, auth } = await service.subscribe('key')
    const keys = {
      p256dh: fromBase64Url(p256dh),
      auth: fromBase64Url(auth),
    }
    const [first, second] = [
      await encryptPush(utf8('hello'), keys, 100),
      await encryptPush(utf8('hello'), keys, 100),
    ]
    expect(first).toHaveLength(HEADER_AND_TAG + 100)
    expect(first.subarray(0, 16)).not.toEqual(second.subarray(0, 16))
    expect(first.subarray(21, 86)).not.toEqual(second.subarray(21, 86))
    await expect(encryptPush(utf8('x'.repeat(100)), keys, 100)).rejects.toThrow(RangeError)
    await expect(encryptPush(utf8('hello'), keys, 4096 - HEADER_AND_TAG + 1)).rejects.toThrow(RangeError)
    expect(await encryptPush(utf8('hello'), keys, 4096 - HEADER_AND_TAG)).toHaveLength(4096)
  })
})

describe('the addresses a push may be sent to', () => {
  const local = env.PUSH_HOSTS.split(' ')
  const deployed = local.filter(host => host !== LOCAL_PUSH_HOST)

  it('are those of the push services of the supported browsers', () => {
    for (const endpoint of [
      'https://fcm.googleapis.com/fcm/send/abc:def',
      'https://web.push.apple.com/QGuQ',
      'https://updates.push.services.mozilla.com/wpush/v2/gAAAA',
      'https://wns2-by3p.notify.windows.com/w/?token=BQYAAA%3d%3d',
    ])
      expect(isPushEndpoint(endpoint, deployed), endpoint).toBe(true)
  })

  it('are nothing else', () => {
    for (const endpoint of [
      undefined,
      7,
      '',
      'fcm.googleapis.com/fcm/send/abc',
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://fcm.googleapis.com:8443/fcm/send/abc',
      'https://user@fcm.googleapis.com/fcm/send/abc',
      'https://fcm.googleapis.com.example.com/fcm/send/abc',
      'https://example.com/#fcm.googleapis.com',
      'https://example.com/?fcm.googleapis.com',
      'https://example.com\\@fcm.googleapis.com/',
      'https://push.apple.com/abc',
      'https://evilpush.apple.com/abc',
      'https://127.0.0.1/push',
      'http://127.0.0.1:4000/push',
      `https://fcm.googleapis.com/${'a'.repeat(2048)}`,
    ])
      expect(isPushEndpoint(endpoint, deployed), String(endpoint)).toBe(false)
  })

  it('include this computer only where that is configured', () => {
    expect(isPushEndpoint('http://127.0.0.1:4000/push', local)).toBe(true)
    expect(isPushEndpoint('http://localhost:4000/push', local)).toBe(false)
    expect(isPushEndpoint('http://fcm.googleapis.com/', local)).toBe(false)
  })
})

describe('delivering to a push service', () => {
  async function device() {
    const service = new SoftPushService()
    const keys = await newVapidKeys()
    const target = await service.subscribe(keys.publicKey)
    const authorization = await vapidHeader(keys, SUBJECT, new URL(target.endpoint).origin, Date.now())
    const requests = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => service.handle(new Request(input as string, init as RequestInit)))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    return {
      service,
      target,
      requests,
      send: (message = pushMessage()) => deliver(authorization, target, message, Date.now()),
    }
  }

  it('sends a message that only the device can read, always of the same size', async () => {
    const { service, target, requests, send } = await device()
    const messages = [
      pushMessage('a'),
      pushMessage('\u3042'.repeat(100)),
    ]
    for (const message of messages)
      expect(await send(message)).toEqual({ kind: 'sent' })
    expect(service.problems).toEqual([])
    const received = service.received(target.endpoint)
    expect(received.map(push => JSON.parse(push.text))).toEqual(messages)
    for (const push of received) {
      expect(push).toMatchObject({
        size: PUSH_PADDED_SIZE + HEADER_AND_TAG,
        ttl: 3 * 24 * 60 * 60,
        topic: 'messages',
        urgency: 'high',
        subject: SUBJECT,
      })
    }
    for (const [, init] of requests.mock.calls)
      expect(init).toMatchObject({ redirect: 'manual' })
  })

  it('tells a device that is gone from a service that is busy', async () => {
    const { service, target, send } = await device()
    for (const status of [401, 403, 404, 410]) {
      service.answer(target.endpoint, { status })
      expect(await send(), String(status)).toEqual({ kind: 'gone' })
    }
    for (const status of [400, 413]) {
      service.answer(target.endpoint, { status })
      expect(await send(), String(status)).toEqual({ kind: 'refused' })
    }
    for (const status of [408, 429, 500, 503]) {
      service.answer(target.endpoint, { status })
      expect(await send(), String(status)).toEqual({ kind: 'later', after: 0 })
    }
    service.answer(target.endpoint, {
      status: 307,
      headers: { Location: 'https://example.com/' },
    })
    expect(await send()).toEqual({ kind: 'refused' })
    expect(service.received(target.endpoint)).toEqual([])
  })

  it('waits as long as a busy service asks, up to an hour', async () => {
    const { service, target, send } = await device()
    for (const [value, after] of [
      ['120', 120_000],
      ['999999', 3_600_000],
      ['soon', 0],
    ] as const) {
      service.answer(target.endpoint, {
        status: 429,
        headers: { 'Retry-After': value },
      })
      expect(await send(), value).toEqual({ kind: 'later', after })
    }
    service.answer(target.endpoint, {
      status: 503,
      headers: {
        'Retry-After': new Date(Date.now() + 90_000).toUTCString(),
      },
    })
    const later = await send()
    expect(later).toMatchObject({ kind: 'later' })
    expect(later.kind === 'later' && later.after).toBeGreaterThan(80_000)
  })

  it('tries again later when the service cannot be reached', async () => {
    const { requests, send } = await device()
    requests.mockRejectedValueOnce(new TypeError('Network connection lost'))
    expect(await send()).toEqual({ kind: 'later', after: 0 })
  })
})
