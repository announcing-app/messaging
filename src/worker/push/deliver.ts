import type { PushMessage } from '../../shared/push.ts'
import { fromBase64Url, utf8 } from '../../shared/base64url.ts'
import { isDeletionNotice } from '../../shared/chat.ts'
import { NOTICE_PERIOD } from '../../shared/lifetime.ts'
import { logProblem } from '../log.ts'
import { encryptPush } from './encrypt.ts'

export const PUSH_PADDED_SIZE = 3000
export const PUSH_TIMEOUT = 5000
export const PUSH_TTL = 3 * 24 * 60 * 60
export const PUSH_TTL_MAX = 28 * 24 * 60 * 60

const TOPIC = 'messages'
const RETRY_AFTER_MAX = 60 * 60 * 1000
const GONE = [401, 403, 404, 410]
const BUSY = [408, 429]

export interface PushTarget {
  endpoint: string
  p256dh: string
  auth: string
}

export type PushOutcome =
  | { kind: 'sent' }
  | { kind: 'gone' }
  | { kind: 'refused' }
  | { kind: 'later', after: number }

function waitOf(response: Response, now: number): number {
  const value = response.headers.get('Retry-After') ?? ''
  const wait = /^\d+$/.test(value)
    ? Number(value) * 1000
    : Date.parse(value) - now
  return wait > 0
    ? Math.min(wait, RETRY_AFTER_MAX)
    : 0
}

function outcomeOf(response: Response, now: number): PushOutcome {
  const { ok, status } = response
  if (ok)
    return { kind: 'sent' }
  if (GONE.includes(status))
    return { kind: 'gone' }
  return status >= 500 || BUSY.includes(status)
    ? {
        kind: 'later',
        after: waitOf(response, now),
      }
    : { kind: 'refused' }
}

function ttlOf(message: PushMessage): number {
  const { kind } = message.notification.data
  return isDeletionNotice(kind)
    ? Math.min(NOTICE_PERIOD[kind] / 1000, PUSH_TTL_MAX)
    : PUSH_TTL
}

export async function deliver(authorization: string, target: PushTarget, message: PushMessage, now: number): Promise<PushOutcome> {
  const { host } = new URL(target.endpoint)
  const limit = new AbortController()
  const timer = setTimeout(() => limit.abort(), PUSH_TIMEOUT)
  try {
    const body = await encryptPush(utf8(JSON.stringify(message)), {
      p256dh: fromBase64Url(target.p256dh),
      auth: fromBase64Url(target.auth),
    }, PUSH_PADDED_SIZE)
    const response = await fetch(target.endpoint, {
      method: 'POST',
      headers: {
        'Authorization': authorization,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        'TTL': String(ttlOf(message)),
        'Topic': TOPIC,
        'Urgency': 'high',
      },
      body,
      redirect: 'manual',
      signal: limit.signal,
    })
    await response.body?.cancel()
    const outcome = outcomeOf(response, now)
    if (outcome.kind !== 'sent')
      console.warn(`Push to ${host} ended with ${response.status}`)
    return outcome
  }
  catch (error) {
    logProblem(`Push to ${host} failed`, error)
    return { kind: 'later', after: 0 }
  }
  finally {
    clearTimeout(timer)
  }
}
