import type { Buffer } from 'node:buffer'
import type { CodeReport, OperatorCommand, OperatorResult, RoomReport, ServiceReport } from '../src/shared/operator.ts'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { request as requestHttp } from 'node:http'
import { request as requestHttps } from 'node:https'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { LOCAL_BASE_DOMAIN, LOCAL_DATABASE_ID } from '../src/shared/local.ts'
import { NO_SUCH_ROOM } from '../src/shared/operator.ts'

const USAGE = `Usage: pnpm operator --mode <local|staging|production> <command>

  status                          Rooms, limits and settings of the service
  room <room>                     Members, storage and lifetime of one room
  delete <room>... --yes          Delete rooms with everything in them
  address <room> <name>           Give a room an address of its own
  address <room> --remove         Take it away again
  capacity <room> <megabytes>     Set the storage limit of a room for good
  code [--uses 1] [--days 30] [--note <text>]
                                  Issue a code for creating rooms
  codes                           List the codes that still work
  revoke <number>                 Take a code back
  creation <open|code>            Let everybody create rooms, or only holders of a code
  limits [--day <n>] [--network <n>]
                                  Rooms a day, in total and from one network
  turnstile <site key> <secret key>
  turnstile --remove              Ask visitors to pass Turnstile, or stop asking
  alerts <https address>
  alerts --remove                 Post a message there when a daily limit is reached
  legal [--terms <https address>] [--privacy <https address>]
  legal --remove                  Link to your terms of use and privacy policy

<room> is the first part of its address. --json prints the plain result.
BASE_DOMAIN has to be set for staging and production.`

const DAY = 24 * 60 * 60 * 1000
const PATIENCE = 60_000
const PAUSE = 2000
const CHUNK = 40
const NAMES: Record<string, string> = { staging: 'messaging-staging', production: 'messaging' }

class Problem extends Error {}

interface Target {
  origin: string
  database: string
  flags: string[]
}

function cf(args: string[]): unknown {
  let output: string
  try {
    output = execFileSync('pnpm', ['exec', 'cf', ...args, '--quiet'], {
      encoding: 'utf8',
      env: { ...process.env, CF_SEND_TELEMETRY: 'false' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  }
  catch (error) {
    const { stdout, stderr } = error as { stdout?: string | Buffer, stderr?: string | Buffer }
    throw new Problem(`${String(stdout ?? '')}${String(stderr ?? '')}`.trim() || 'The cf command failed.')
  }
  return JSON.parse(output)
}

function findTarget(mode: string | undefined): Target {
  if (mode === 'local') {
    const state = process.env.LOCAL_STATE_DIR
    return {
      origin: `http://${LOCAL_BASE_DOMAIN}:${process.env.LOCAL_PORT ?? 5173}`,
      database: LOCAL_DATABASE_ID,
      flags: state
        ? ['--local', '--persist-to', state]
        : ['--local'],
    }
  }
  const name = mode && NAMES[mode]
  if (!name)
    throw new Problem(USAGE)
  const domain = process.env.BASE_DOMAIN
  if (!domain)
    throw new Problem('Set BASE_DOMAIN to the domain of the service.')
  const databases = cf(['d1', 'list', '--name', name]) as { name: string, uuid: string }[]
  const database = databases.find(item => item.name === name)?.uuid
  if (!database)
    throw new Problem(`There is no D1 database called "${name}" in this Cloudflare account.`)
  return { origin: `https://${domain}`, database, flags: [] }
}

function query({ database, flags }: Target, sql: string, params: string[]): unknown[][] {
  const [reply] = cf([
    'd1',
    'raw',
    database,
    ...flags,
    '--body',
    JSON.stringify({ sql, params }),
  ]) as { results: { rows: unknown[][] } }[]
  return reply?.results.rows ?? []
}

function knock({ origin }: Target): Promise<number> {
  const url = new URL('/api/operations', origin)
  const secure = url.protocol === 'https:'
  return new Promise((resolve, reject) => {
    const request = (secure
      ? requestHttps
      : requestHttp)({
      hostname: secure
        ? url.hostname
        : '127.0.0.1',
      port: url.port,
      path: url.pathname,
      method: 'POST',
      headers: {
        'Host': url.host,
        'Origin': url.origin,
        'Content-Type': 'application/json',
        'Content-Length': 2,
      },
      timeout: PATIENCE,
    }, (response) => {
      response.resume()
      response.on('end', () => resolve(response.statusCode ?? 0))
    })
    request.on('timeout', () => request.destroy(new Error('No answer in time')))
    request.on('error', reject)
    request.end('{}')
  })
}

async function runAll(target: Target, commands: OperatorCommand[], onResult: (index: number, result: OperatorResult) => void): Promise<void> {
  const open = new Map(commands.map((_, index) => [
    randomBytes(16).toString('base64url'),
    index,
  ]))
  const ids = () => JSON.stringify([
    ...open.keys(),
  ])
  const withdraw = () => query(target, 'DELETE FROM operations WHERE id IN (SELECT value FROM json_each(?))', [
    ids(),
  ])
  const interrupted = () => {
    withdraw()
    process.exit(130)
  }
  process.once('SIGINT', interrupted)
  process.once('SIGTERM', interrupted)
  let answer = 'nothing'
  try {
    query(
      target,
      `INSERT INTO operations (id, command, requested_at)
       SELECT value ->> 'id', value ->> 'command', CAST(unixepoch('subsec') * 1000 AS INTEGER) + key FROM json_each(?)`,
      [
        JSON.stringify([...open].map(([id, index]) => ({
          id,
          command: JSON.stringify(commands[index]),
        }))),
      ],
    )
    let deadline = Date.now() + PATIENCE
    while (open.size > 0) {
      try {
        answer = `HTTP ${await knock(target)}`
      }
      catch (error) {
        answer = (error as Error).message
      }
      const rows = query(target, 'DELETE FROM operations WHERE id IN (SELECT value FROM json_each(?)) AND result IS NOT NULL RETURNING id, result', [
        ids(),
      ])
      const answers = rows.map(([id, result]) => ({
        id: String(id),
        index: open.get(String(id))!,
        result: JSON.parse(String(result)) as OperatorResult,
      }))
      for (const { id, index, result } of answers.sort((a, b) => a.index - b.index)) {
        open.delete(id)
        onResult(index, result)
      }
      if (rows.length > 0)
        deadline = Date.now() + PATIENCE
      else if (Date.now() < deadline)
        await delay(PAUSE)
      else
        throw new Problem(`${target.origin} did not say what became of this. Its last answer was: ${answer}`)
    }
  }
  finally {
    process.off('SIGINT', interrupted)
    process.off('SIGTERM', interrupted)
    if (open.size > 0)
      withdraw()
  }
}

async function run(target: Target, command: OperatorCommand): Promise<unknown> {
  let answer: OperatorResult | undefined
  await runAll(target, [command], (_, result) => answer = result)
  if (!answer!.ok)
    throw new Problem(answer!.error)
  return answer!.value
}

async function deleteRooms(target: Target, rooms: string[]): Promise<void> {
  const unknown = new Set(rooms)
  try {
    for (let start = 0; start < rooms.length; start += CHUNK) {
      const chunk = rooms.slice(start, start + CHUNK)
      await runAll(target, chunk.map(room => ({ do: 'delete', room })), (index, result) => {
        const room = chunk[index]!
        unknown.delete(room)
        console.log(`${room}: ${result.ok
          ? 'deleted'
          : result.error}`)
        if (!result.ok && result.error !== NO_SUCH_ROOM)
          process.exitCode = 1
      })
    }
  }
  finally {
    for (const room of unknown)
      console.log(`${room}: unknown`)
  }
}

function size(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}

function moment(at: number): string {
  return new Date(at).toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' })
}

function table(rows: [string, string | number][]): string {
  return rows.map(([label, value]) => `${label.padEnd(16)}${value}`).join('\n')
}

function describeService(report: ServiceReport): string {
  return table([
    ['Rooms', report.rooms],
    ['Created today', `${report.today} of ${report.roomsPerDay}, at most ${report.roomsPerAddress} from one network`],
    [
      'Creation',
      report.creation === 'code'
        ? 'only with a code'
        : 'open to everybody',
    ],
    [
      'Turnstile',
      report.challenge
        ? 'on'
        : 'off',
    ],
    [
      'Alerts',
      report.alerts
        ? 'on'
        : 'off',
    ],
    ['Terms of use', report.legal.terms ?? '-'],
    ['Privacy policy', report.legal.privacy ?? '-'],
  ])
}

function describeRoom(report: RoomReport): string {
  const { members, storage, next } = report
  return table([
    ['Room', report.id],
    ['Own address', report.alias ?? '-'],
    ['Location', report.location ?? '-'],
    ['Created', `${moment(report.createdAt)}${report.ready
      ? ''
      : ', not set up yet'}`],
    ['Members', `${members.active} active, ${members.invited} invited, ${members.suspended} suspended`],
    ['Storage', `${size(storage.used)} of ${size(storage.capacity)}${storage.expands
      ? ', grows by itself'
      : ''}`],
    [
      'Last message',
      report.lastWrittenAt === null
        ? '-'
        : moment(report.lastWrittenAt),
    ],
    [
      next.act === 'delete'
        ? 'To be deleted'
        : 'To be warned',
      moment(next.at),
    ],
  ])
}

function describeCodes(codes: CodeReport[]): string {
  return codes.length === 0
    ? 'There are no codes.'
    : codes.map(code => `${String(code.id).padEnd(6)}${String(code.usesLeft).padStart(5)} left, until ${moment(code.expiresAt)}  ${code.note}`).join('\n')
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      mode: { type: 'string' },
      json: { type: 'boolean' },
      yes: { type: 'boolean' },
      remove: { type: 'boolean' },
      uses: { type: 'string', default: '1' },
      days: { type: 'string', default: '30' },
      note: { type: 'string', default: '' },
      day: { type: 'string' },
      network: { type: 'string' },
      terms: { type: 'string' },
      privacy: { type: 'string' },
    },
  })
  const [name, ...operands] = positionals
  const [first, second] = operands
  if (!name || (operands.length > 2 && name !== 'delete'))
    throw new Problem(USAGE)
  const target = findTarget(values.mode)

  function given(value: string | undefined): string {
    if (!value)
      throw new Problem(USAGE)
    return value
  }

  async function perform<T>(command: OperatorCommand, describe: (value: T) => string): Promise<void> {
    const value = await run(target, command) as T
    console.log(values.json
      ? JSON.stringify(value)
      : describe(value))
  }

  switch (name) {
    case 'status':
      return await perform({ do: 'status' }, describeService)
    case 'room':
      return await perform({
        do: 'show',
        room: given(first),
      }, describeRoom)
    case 'delete': {
      const rooms = operands.map(given)
      if (rooms.length === 0)
        throw new Problem(USAGE)
      if (!values.yes)
        throw new Problem(`This deletes ${rooms.join(', ')} on ${target.origin} with everything in it, and cannot be undone. Add --yes to go on.`)
      return await deleteRooms(target, rooms)
    }
    case 'address':
      return await perform<{ id: string, alias: string | null }>({
        do: 'alias',
        room: given(first),
        alias: values.remove
          ? null
          : given(second),
      }, ({ id, alias }) => `The room is at ${target.origin.replace('://', `://${alias ?? id}.`)}/ now. Its members have to enter again.`)
    case 'capacity':
      return await perform<{ used: number, capacity: number }>({
        do: 'capacity',
        room: given(first),
        capacity: Number(given(second)) * 1_000_000,
      }, ({ used, capacity }) => `${size(used)} of ${size(capacity)} are in use.`)
    case 'creation':
      if (first !== 'open' && first !== 'code')
        throw new Problem(USAGE)
      return await perform({ do: 'creation', mode: first }, () => first === 'code'
        ? 'Rooms can be created only with a code now.'
        : 'Everybody can create rooms now.')
    case 'limits':
      if (values.day === undefined && values.network === undefined)
        throw new Problem(USAGE)
      return await perform({
        do: 'limits',
        roomsPerDay: values.day === undefined
          ? undefined
          : Number(values.day),
        roomsPerAddress: values.network === undefined
          ? undefined
          : Number(values.network),
      }, () => 'The limits are set.')
    case 'code': {
      const code = randomBytes(16).toString('base64url')
      const link = `${target.origin}/#code=${code}`
      const expiresAt = Date.now() + Number(values.days) * DAY
      const issued = await run(target, {
        do: 'issue',
        hash: createHash('sha256').update(code).digest('base64url'),
        uses: Number(values.uses),
        expiresAt,
        note: values.note,
      }) as { id: number }
      console.log(values.json
        ? JSON.stringify({ ...issued, code, link })
        : `${link}\n\nCode ${issued.id} creates ${values.uses} room(s) until ${moment(expiresAt)}. It is shown only now.`)
      return
    }
    case 'codes':
      return await perform({ do: 'codes' }, describeCodes)
    case 'revoke':
      return await perform({
        do: 'revoke',
        id: Number(given(first)),
      }, () => 'The code does not work any more.')
    case 'turnstile':
      return await perform({
        do: 'challenge',
        keys: values.remove
          ? null
          : {
              site: given(first),
              secret: given(second),
            },
      }, () => values.remove
        ? 'Visitors are not asked to pass Turnstile any more.'
        : 'Visitors have to pass Turnstile now.')
    case 'alerts':
      return await perform({
        do: 'alerts',
        url: values.remove
          ? null
          : given(first),
      }, () => values.remove
        ? 'Nobody is alerted any more.'
        : 'The address took a test alert.')
    case 'legal': {
      const links = {
        terms: values.terms ?? null,
        privacy: values.privacy ?? null,
      }
      if ((links.terms !== null || links.privacy !== null) === Boolean(values.remove))
        throw new Problem(USAGE)
      return await perform({ do: 'legal', links }, () => table([
        ['Terms of use', links.terms ?? '-'],
        ['Privacy policy', links.privacy ?? '-'],
      ]))
    }
    default:
      throw new Problem(USAGE)
  }
}

try {
  await main()
}
catch (error) {
  if (!(error instanceof Problem) && !(error instanceof TypeError))
    throw error
  console.error(error.message)
  process.exitCode = 1
}
