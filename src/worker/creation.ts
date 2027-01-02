import type { ApiErrorCode } from '../shared/api.ts'
import type { Settings } from './settings.ts'
import { randomToken } from '../shared/base64url.ts'
import { CODE_PATTERN } from '../shared/operator.ts'
import { hashNetwork } from './address.ts'
import { hashToken } from './tokens.ts'
import { passesTurnstile, TURNSTILE_TOKEN_MAX_LENGTH } from './turnstile.ts'

const DAY = 24 * 60 * 60 * 1000
const ALERT_TIMEOUT = 5000

export type Admission =
  | { ok: true, limitReached: boolean }
  | { ok: false, error: Extract<ApiErrorCode, 'code_required' | 'code_invalid' | 'challenge_failed' | 'address_limit' | 'day_limit'> }

export interface CreationRequest {
  code: unknown
  challenge: unknown
  address: string | undefined
  now: number
}

async function takeCode(db: D1Database, code: string, now: number): Promise<boolean> {
  return await db.prepare(
    'UPDATE creation_codes SET uses_left = uses_left - 1 WHERE hash = ? AND uses_left > 0 AND expires_at > ? RETURNING id',
  ).bind(await hashToken(code), now).first() !== null
}

async function today(db: D1Database, now: number): Promise<{ day: number, salt: string }> {
  const day = Math.floor(now / DAY)
  const known = await db.prepare('SELECT salt FROM creation_days WHERE day = ?').bind(day).first<{ salt: string }>()
  if (known)
    return { day, salt: known.salt }
  const replies = await db.batch<{ salt: string }>([
    db.prepare('DELETE FROM creation_addresses WHERE day < ?').bind(day),
    db.prepare('DELETE FROM creation_days WHERE day < ?').bind(day),
    db.prepare('INSERT INTO creation_days (day, salt) VALUES (?, ?) ON CONFLICT DO NOTHING').bind(day, randomToken()),
    db.prepare('SELECT salt FROM creation_days WHERE day = ?').bind(day),
  ])
  return { day, salt: replies.at(-1)!.results[0]!.salt }
}

async function count(db: D1Database, settings: Settings, address: string | undefined, now: number): Promise<Admission> {
  const { day, salt } = await today(db, now)
  if (address !== undefined) {
    const counted = await db.prepare(
      `INSERT INTO creation_addresses (day, address, rooms) VALUES (?, ?, 1)
       ON CONFLICT (day, address) DO UPDATE SET rooms = rooms + 1 WHERE rooms < ?
       RETURNING rooms`,
    ).bind(day, await hashNetwork(salt, address), settings.roomsPerAddress).first()
    if (!counted)
      return { ok: false, error: 'address_limit' }
  }
  const counted = await db.prepare(
    'UPDATE creation_days SET rooms = rooms + 1 WHERE day = ? AND rooms < ? RETURNING rooms',
  ).bind(day, settings.roomsPerDay).first<{ rooms: number }>()
  return counted
    ? { ok: true, limitReached: counted.rooms === settings.roomsPerDay }
    : { ok: false, error: 'day_limit' }
}

export async function admit(env: Env, settings: Settings, request: CreationRequest): Promise<Admission> {
  const { code, challenge, address, now } = request
  if (code !== undefined) {
    return typeof code === 'string' && CODE_PATTERN.test(code) && await takeCode(env.DB, code, now)
      ? { ok: true, limitReached: false }
      : { ok: false, error: 'code_invalid' }
  }
  if (settings.creation === 'code')
    return { ok: false, error: 'code_required' }
  if (settings.challenge) {
    const passed = typeof challenge === 'string' && challenge.length > 0 && challenge.length <= TURNSTILE_TOKEN_MAX_LENGTH
      && await passesTurnstile({
        url: env.TURNSTILE_VERIFY_URL,
        secret: settings.challenge.secret,
        token: challenge,
        address,
      })
    if (!passed)
      return { ok: false, error: 'challenge_failed' }
  }
  return await count(env.DB, settings, address, now)
}

export async function alertOperator(url: string, text: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, content: text }),
      signal: AbortSignal.timeout(ALERT_TIMEOUT),
    })
    if (!response.ok)
      console.error(`The alert was refused with ${response.status}`)
    return response.ok
  }
  catch (error) {
    console.error('The alert could not be sent', error)
    return false
  }
}
