import type { CodeReport, CreationMode, OperatorCommand, OperatorResult, RoomReport, ServiceReport } from '../shared/operator.ts'
import type { DirectoryEntry } from './directory.ts'
import type { Room } from './room/index.ts'
import { CAPACITY_MAX, CAPACITY_MIN, CODE_NOTE_MAX_LENGTH, CODE_USES_MAX, COMMAND_LIFETIME, CREATION_MODES, NO_SUCH_ROOM } from '../shared/operator.ts'
import { isLabel } from '../shared/site.ts'
import { alertOperator } from './creation.ts'
import { findEntry, removeEntry, setAlias } from './directory.ts'
import { logProblem } from './log.ts'
import { readSettings, writeSetting } from './settings.ts'
import { isObject, parseToken } from './validate.ts'

const DAY = 24 * 60 * 60 * 1000
const BATCH = 8
const CLAIM_LIFETIME = 30_000
const LIMIT_MAX = 1_000_000
const KEY = /^[\w-]{1,100}$/

export interface OperatorContext {
  db: D1Database
  rooms: DurableObjectNamespace<Room>
  domain: string
  now: number
}

type Input = Record<string, unknown>
type Handler = (context: OperatorContext, input: Input) => Promise<OperatorResult>

function done(value: unknown = null): OperatorResult {
  return { ok: true, value }
}

function refuse(error: string): OperatorResult {
  return { ok: false, error }
}

function isCount(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}

function isAddress(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('https://') && URL.canParse(value)
}

function inRoom(act: (context: OperatorContext, entry: DirectoryEntry, stub: DurableObjectStub<Room>, input: Input) => Promise<OperatorResult>): Handler {
  return async (context, input) => {
    const entry = typeof input.room === 'string'
      ? await findEntry(context.db, input.room.toLowerCase())
      : undefined
    return entry
      ? await act(context, entry, context.rooms.getByName(entry.id), input)
      : refuse(NO_SUCH_ROOM)
  }
}

const HANDLERS: Record<OperatorCommand['do'], Handler> = {
  status: async ({ db, now }) => {
    const settings = await readSettings(db)
    const rooms = await db.prepare('SELECT COUNT(*) AS n FROM rooms').first<number>('n')
    const today = await db.prepare('SELECT rooms FROM creation_days WHERE day = ?').bind(Math.floor(now / DAY)).first<number>('rooms')
    return done({
      rooms: rooms ?? 0,
      today: today ?? 0,
      creation: settings.creation,
      roomsPerDay: settings.roomsPerDay,
      roomsPerAddress: settings.roomsPerAddress,
      challenge: settings.challenge !== null,
      alerts: settings.alerts !== null,
      legal: settings.legal,
    } satisfies ServiceReport)
  },

  show: inRoom(async (_, entry, stub) => {
    const overview = await stub.overview()
    return overview
      ? done({
          ...entry,
          ...overview,
        } satisfies RoomReport)
      : refuse('The room is listed, but it holds nothing. It can be deleted.')
  }),

  delete: inRoom(async ({ db }, entry, stub) => {
    await stub.erase()
    await removeEntry(db, entry.id)
    return done({ id: entry.id })
  }),

  alias: inRoom(async ({ db }, entry, stub, input) => {
    const alias = typeof input.alias === 'string'
      ? input.alias.toLowerCase()
      : input.alias
    if (alias !== null && !(typeof alias === 'string' && isLabel(alias)))
      return refuse('An address may have up to 63 letters, digits and hyphens, and may not start or end with a hyphen.')
    if (alias === entry.id)
      return refuse('This is the address that the room has anyway.')
    if (!await setAlias(db, entry.id, alias))
      return refuse('Another room has this address.')
    await stub.moved(alias)
    return done({ id: entry.id, alias })
  }),

  capacity: inRoom(async (_, __, stub, { capacity }) => {
    if (!isCount(capacity, CAPACITY_MIN, CAPACITY_MAX))
      return refuse('The capacity is out of range.')
    const storage = await stub.setCapacity(capacity)
    return storage
      ? done(storage)
      : refuse('The room is listed, but it holds nothing. It can be deleted.')
  }),

  creation: async ({ db }, input) => {
    const mode: CreationMode | undefined = CREATION_MODES.find(mode => mode === input.mode)
    if (!mode)
      return refuse('Unknown mode.')
    await writeSetting(db, 'creation', mode)
    return done()
  },

  limits: async ({ db }, { roomsPerDay, roomsPerAddress }) => {
    for (const limit of [roomsPerDay, roomsPerAddress]) {
      if (limit !== undefined && !isCount(limit, 1, LIMIT_MAX))
        return refuse('A limit must be a number from 1.')
    }
    if (roomsPerDay !== undefined)
      await writeSetting(db, 'rooms_per_day', String(roomsPerDay))
    if (roomsPerAddress !== undefined)
      await writeSetting(db, 'rooms_per_address', String(roomsPerAddress))
    return done()
  },

  issue: async ({ db, now }, { hash, uses, expiresAt, note }) => {
    if (!parseToken(hash) || !isCount(uses, 1, CODE_USES_MAX) || !isCount(expiresAt, now + 1, Number.MAX_SAFE_INTEGER))
      return refuse('The code is malformed.')
    if (typeof note !== 'string' || note.length > CODE_NOTE_MAX_LENGTH)
      return refuse(`A note may have up to ${CODE_NOTE_MAX_LENGTH} characters.`)
    const row = await db.prepare(
      `INSERT INTO creation_codes (hash, note, uses_left, created_at, expires_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (hash) DO UPDATE SET note = excluded.note
       RETURNING id`,
    ).bind(hash, note, uses, now, expiresAt).first<{ id: number }>()
    return done(row)
  },

  codes: async ({ db, now }) => {
    const { results } = await db.prepare(
      `SELECT id, note, uses_left AS usesLeft, created_at AS createdAt, expires_at AS expiresAt
       FROM creation_codes WHERE expires_at > ? AND uses_left > 0 ORDER BY id`,
    ).bind(now).all<CodeReport>()
    return done(results)
  },

  revoke: async ({ db }, { id }) => {
    const removed = await db.prepare('DELETE FROM creation_codes WHERE id = ?').bind(isCount(id, 1, Number.MAX_SAFE_INTEGER)
      ? id
      : 0).run()
    return removed.meta.changes === 1
      ? done()
      : refuse('There is no such code.')
  },

  challenge: async ({ db }, { keys }) => {
    if (keys !== null && !(isObject(keys) && typeof keys.site === 'string' && KEY.test(keys.site) && typeof keys.secret === 'string' && KEY.test(keys.secret)))
      return refuse('The keys are malformed.')
    await writeSetting(db, 'challenge', keys === null
      ? null
      : JSON.stringify({ site: keys.site, secret: keys.secret }))
    return done()
  },

  legal: async ({ db }, { links }) => {
    if (!isObject(links) || [links.terms, links.privacy].some(link => link !== null && !isAddress(link)))
      return refuse('The documents need an https address.')
    await writeSetting(db, 'terms', links.terms as string | null)
    await writeSetting(db, 'privacy', links.privacy as string | null)
    return done()
  },

  alerts: async ({ db, domain }, { url }) => {
    if (url !== null && !isAddress(url))
      return refuse('Alerts can only go to an https address.')
    await writeSetting(db, 'alerts', url)
    if (url !== null && !await alertOperator(url, `${domain}: alerts will arrive here.`))
      return refuse('The address was saved, but it did not accept a test alert.')
    return done()
  },
}

function read(text: string): Input | undefined {
  try {
    const input: unknown = JSON.parse(text)
    return isObject(input)
      ? input
      : undefined
  }
  catch {
    return undefined
  }
}

async function perform(context: OperatorContext, input: Input | undefined): Promise<OperatorResult> {
  if (typeof input?.do !== 'string' || !Object.hasOwn(HANDLERS, input.do))
    return refuse('Unknown command.')
  console.warn(`Operator command: ${input.do}${typeof input.room === 'string'
    ? ` ${input.room}`
    : ''}`)
  try {
    return await HANDLERS[input.do as OperatorCommand['do']](context, input)
  }
  catch (error) {
    logProblem(`The command ${input.do} failed`, error)
    return refuse('The command failed. The log of the Worker has the reason.')
  }
}

export async function tidyOperations(db: D1Database, now: number): Promise<void> {
  await db.prepare('DELETE FROM operations WHERE requested_at < ?').bind(now - DAY).run()
}

export async function runOperations(context: OperatorContext): Promise<void> {
  const { db, now } = context
  const waiting = 'result IS NULL AND requested_at > ?1 AND (started_at IS NULL OR started_at <= ?2)'
  const limits = [now - COMMAND_LIFETIME, now - CLAIM_LIFETIME]
  if (!await db.prepare(`SELECT 1 FROM operations WHERE ${waiting} LIMIT 1`).bind(...limits).first())
    return
  const { results: claimed } = await db.prepare(
    `UPDATE operations SET started_at = ?3
     WHERE ${waiting} AND id IN (SELECT id FROM operations WHERE ${waiting} ORDER BY requested_at LIMIT ?4)
     RETURNING id, command, requested_at`,
  ).bind(...limits, now, BATCH).all<{ id: string, command: string, requested_at: number }>()
  const requests = claimed
    .sort((a, b) => a.requested_at - b.requested_at)
    .map(({ id, command }) => ({
      id,
      input: read(command),
    }))

  async function finish({ id, input }: typeof requests[number]): Promise<void> {
    const result = await perform(context, input)
    await db.prepare('UPDATE operations SET result = ? WHERE id = ?').bind(JSON.stringify(result), id).run()
  }

  if (requests.every(({ input }) => input?.do === 'delete')) {
    await Promise.all(requests.map(finish))
  }
  else {
    for (const request of requests)
      await finish(request)
  }
}
