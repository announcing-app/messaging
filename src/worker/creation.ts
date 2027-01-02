import type { ApiErrorCode } from '../shared/api.ts'
import type { Settings } from './settings.ts'
import { randomToken } from '../shared/base64url.ts'
import { CODE_PATTERN } from '../shared/operator.ts'
import { hashNetwork, networksOf } from './address.ts'
import { logProblem } from './log.ts'
import { hashToken } from './tokens.ts'
import { passesTurnstile, TURNSTILE_TOKEN_MAX_LENGTH } from './turnstile.ts'

const DAY = 24 * 60 * 60 * 1000
const ALERT_TIMEOUT = 5000

const WIDE_FACTOR = 3

export type Admission =
  | { ok: true, limitReached: boolean, code?: string }
  | { ok: false, error: Extract<ApiErrorCode, 'code_required' | 'code_invalid' | 'challenge_failed' | 'address_limit' | 'day_limit'> }

export interface CreationRequest {
  code: unknown
  challenge: unknown
  address: string | undefined
  now: number
}

function dayOf(now: number): number {
  return Math.floor(now / DAY)
}

async function takeCode(db: D1Database, code: string, now: number): Promise<boolean> {
  return await db.prepare(
    'UPDATE creation_codes SET uses_left = uses_left - 1 WHERE hash = ? AND uses_left > 0 AND expires_at > ? RETURNING id',
  ).bind(await hashToken(code), now).first() !== null
}

export async function returnCode(db: D1Database, code: string): Promise<void> {
  await db.prepare('UPDATE creation_codes SET uses_left = uses_left + 1 WHERE hash = ?').bind(await hashToken(code)).run()
}

async function today(db: D1Database, day: number): Promise<{ salt: string, rooms: number }> {
  const read = db.prepare('SELECT salt, rooms FROM creation_days WHERE day = ?').bind(day)
  const known = await read.first<{ salt: string, rooms: number }>()
  if (known)
    return known
  await db.prepare('INSERT INTO creation_days (day, salt) VALUES (?, ?) ON CONFLICT DO NOTHING').bind(day, randomToken()).run()
  return (await read.first<{ salt: string, rooms: number }>())!
}

async function countNetwork(db: D1Database, day: number, network: string, limit: number): Promise<boolean> {
  return await db.prepare(
    `INSERT INTO creation_addresses (day, address, rooms) VALUES (?, ?, 1)
     ON CONFLICT (day, address) DO UPDATE SET rooms = rooms + 1 WHERE rooms < ?
     RETURNING rooms`,
  ).bind(day, network, limit).first() !== null
}

async function count(db: D1Database, settings: Settings, address: string | undefined, now: number): Promise<Admission> {
  const day = dayOf(now)
  const { salt, rooms } = await today(db, day)
  if (rooms >= settings.roomsPerDay)
    return { ok: false, error: 'day_limit' }
  for (const [index, network] of networksOf(address).entries()) {
    const limit = index === 0
      ? settings.roomsPerAddress
      : settings.roomsPerAddress * WIDE_FACTOR
    if (!await countNetwork(db, day, await hashNetwork(salt, network), limit))
      return { ok: false, error: 'address_limit' }
  }
  const counted = await db.prepare(
    'UPDATE creation_days SET rooms = rooms + 1 WHERE day = ? AND rooms < ? RETURNING rooms',
  ).bind(day, settings.roomsPerDay).first<{ rooms: number }>()
  return counted
    ? { ok: true, limitReached: counted.rooms === settings.roomsPerDay }
    : { ok: false, error: 'day_limit' }
}

export async function tidyCreation(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM creation_addresses WHERE day < ?').bind(dayOf(now)),
    db.prepare('DELETE FROM creation_days WHERE day < ?').bind(dayOf(now)),
    db.prepare('DELETE FROM creation_codes WHERE expires_at <= ? OR uses_left <= 0').bind(now),
  ])
}

export async function admit(env: Env, settings: Settings, request: CreationRequest): Promise<Admission> {
  const { code, challenge, address, now } = request
  if (code !== undefined) {
    return typeof code === 'string' && CODE_PATTERN.test(code) && await takeCode(env.DB, code, now)
      ? { ok: true, limitReached: false, code }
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
    logProblem('The alert could not be sent', error)
    return false
  }
}
