import type { ApiErrorBody, CreateRoomResponse, SiteResponse } from '../../src/shared/api.ts'
import { createScheduledController } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { networksOf } from '../../src/worker/address.ts'
import worker from '../../src/worker/index.ts'
import { Room } from '../../src/worker/room/index.ts'
import { BASE_ORIGIN, Browser, issueCode, operate } from './support/client.ts'

const DAY = 24 * 60 * 60 * 1000
const MORNING = Date.UTC(2027, 3, 1, 6)

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const table of [
    'settings',
    'creation_days',
    'creation_addresses',
    'creation_codes',
    'rooms',
  ])
    await env.DB.prepare(`DELETE FROM ${table}`).run()
})

function setClock(now: number): void {
  vi.useFakeTimers({
    now,
    toFake: ['Date'],
  })
}

function create(address?: string, extra: object = {}) {
  return new Browser().post<CreateRoomResponse & ApiErrorBody>(`${BASE_ORIGIN}/api/rooms`, {
    name: 'Lunch',
    location: 'apac',
    ...extra,
  }, address === undefined
    ? {}
    : { 'CF-Connecting-IP': address })
}

async function rows(table: string): Promise<number> {
  return await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>('n') ?? 0
}

async function tidy(now: number): Promise<void> {
  await worker.scheduled(createScheduledController({
    scheduledTime: new Date(now),
  }), env)
}

function terms() {
  return new Browser().get<SiteResponse>(`${BASE_ORIGIN}/api/site`)
}

describe('creating rooms from one network', () => {
  it('is possible ten times a day', async () => {
    setClock(MORNING)
    for (let i = 0; i < 10; i++)
      expect((await create('203.0.113.7')).status).toBe(201)
    expect(await create('203.0.113.7')).toMatchObject({
      status: 429,
      body: { error: 'address_limit' },
    })
    expect(await rows('rooms')).toBe(10)
    expect((await create('203.0.113.8')).status).toBe(201)
    setClock(MORNING + DAY)
    expect((await create('203.0.113.7')).status).toBe(201)
  })

  it('counts an IPv6 network as one', async () => {
    await operate({ do: 'limits', roomsPerAddress: 1 })
    expect((await create('2001:db8:1:2:aaaa::1')).status).toBe(201)
    expect((await create('2001:0DB8:0001:0002::ffff')).status).toBe(429)
    expect((await create('2001:db8:1:3::1')).status).toBe(201)
  })

  it('gives a wider IPv6 network three times as much', async () => {
    await operate({ do: 'limits', roomsPerAddress: 2 })
    for (let i = 0; i < 6; i++)
      expect((await create(`2001:db8:1:${i}::1`)).status).toBe(201)
    expect(await create('2001:db8:1:77::1')).toMatchObject({
      status: 429,
      body: { error: 'address_limit' },
    })
    expect((await create('2001:db8:2:1::1')).status).toBe(201)
  })

  it('does not keep the address, and nothing that stands for it beyond the day', async () => {
    setClock(MORNING)
    await create('203.0.113.7')
    await create('2001:db8:1:2::1')
    const dump = JSON.stringify(await env.DB.batch([
      env.DB.prepare('SELECT * FROM creation_addresses'),
      env.DB.prepare('SELECT * FROM creation_days'),
      env.DB.prepare('SELECT * FROM rooms'),
    ]))
    expect(dump).not.toMatch(/203\.0\.113|2001:db8/)
    expect(await rows('creation_addresses')).toBe(3)

    await tidy(MORNING + 1000)
    expect(await rows('creation_addresses')).toBe(3)
    await tidy(MORNING + DAY)
    expect(await rows('creation_days')).toBe(0)
    expect(await rows('creation_addresses')).toBe(0)
  })

  it.each([
    [undefined, []],
    [
      '203.0.113.7',
      ['203.0.113.7'],
    ],
    [
      '2001:db8:1:2:3:4:5:6',
      ['2001:db8:1:2::/64', '2001:db8:1::/48'],
    ],
    [
      '2001:db8::1',
      ['2001:db8:0:0::/64', '2001:db8:0::/48'],
    ],
    [
      '2001:DB8:00a1:0:ffff::',
      ['2001:db8:a1:0::/64', '2001:db8:a1::/48'],
    ],
    [
      '::1',
      ['0:0:0:0::/64', '0:0:0::/48'],
    ],
    [
      '::',
      ['0:0:0:0::/64', '0:0:0::/48'],
    ],
  ])('takes %s for the networks %j', (address, networks) => {
    expect(networksOf(address)).toEqual(networks)
  })
})

describe('creating rooms on one day', () => {
  it('stops at the limit of the service, and tells the operator once', async () => {
    setClock(MORNING)
    const alerts: unknown[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      alerts.push({
        url: String(input),
        body: JSON.parse(String(init?.body)) as unknown,
      })
      return new Response('ok')
    })
    expect(await operate({ do: 'alerts', url: 'https://hooks.example/secret' })).toEqual({ ok: true, value: null })
    await operate({ do: 'limits', roomsPerDay: 2 })
    expect(alerts.splice(0)).toHaveLength(1)

    expect((await create('203.0.113.1')).status).toBe(201)
    expect(alerts).toEqual([])
    expect((await create('203.0.113.2')).status).toBe(201)
    for (const address of ['203.0.113.3', '203.0.113.4', undefined]) {
      expect(await create(address)).toMatchObject({
        status: 429,
        body: { error: 'day_limit' },
      })
    }
    const text = expect.stringContaining('the limit of 2 new rooms a day has been reached') as string
    await vi.waitFor(() => expect(alerts).toEqual([
      {
        url: 'https://hooks.example/secret',
        body: { text, content: text },
      },
    ]))
    expect(await rows('rooms')).toBe(2)

    setClock(MORNING + DAY)
    expect((await create('203.0.113.3')).status).toBe(201)
  })

  it('leaves the share of a network alone once the day is full', async () => {
    setClock(MORNING)
    await operate({ do: 'limits', roomsPerDay: 1, roomsPerAddress: 1 })
    expect((await create('203.0.113.1')).status).toBe(201)
    expect((await create('203.0.113.2')).body.error).toBe('day_limit')
    await operate({ do: 'limits', roomsPerDay: 2 })
    expect((await create('203.0.113.2')).status).toBe(201)
  })

  it('goes on when the alert cannot be delivered', async () => {
    const problems = vi.spyOn(console, 'error').mockImplementation(() => {})
    await operate({ do: 'limits', roomsPerDay: 1 })
    await env.DB.prepare(`INSERT INTO settings (name, value) VALUES ('alerts', 'https://hooks.example/gone')`).run()
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('unreachable'))
    expect((await create()).status).toBe(201)
    await vi.waitFor(() => expect(problems).toHaveBeenCalledOnce())
  })
})

describe('a creation code', () => {
  it('is needed when the operator says so', async () => {
    await operate({ do: 'creation', mode: 'code' })
    expect((await terms()).body).toMatchObject({
      creation: { code: true, challenge: null },
    })
    expect(await create()).toMatchObject({
      status: 403,
      body: { error: 'code_required' },
    })
    const code = await issueCode()
    expect((await create(undefined, { code })).status).toBe(201)
    expect(await create(undefined, { code })).toMatchObject({
      status: 403,
      body: { error: 'code_invalid' },
    })
    await operate({ do: 'creation', mode: 'open' })
    expect((await terms()).body).toMatchObject({
      creation: { code: false },
    })
    expect((await create()).status).toBe(201)
  })

  it('lets its holder past every other limit, as often as it says', async () => {
    await operate({ do: 'limits', roomsPerDay: 1, roomsPerAddress: 1 })
    await operate({
      do: 'challenge',
      keys: { site: 'site', secret: 'secret' },
    })
    const code = await issueCode(3)
    for (let i = 0; i < 3; i++)
      expect((await create('203.0.113.7', { code })).status).toBe(201)
    expect((await create('203.0.113.7', { code })).status).toBe(403)
    expect(await rows('creation_days')).toBe(0)
  })

  it('ends with its time, and can be taken back', async () => {
    setClock(MORNING)
    const short = await issueCode(5, DAY)
    setClock(MORNING + DAY)
    expect((await create(undefined, { code: short })).status).toBe(403)

    const revoked = await issueCode(5)
    const { value } = await operate({ do: 'codes' }) as { value: { id: number, usesLeft: number, note: string }[] }
    expect(value).toMatchObject([
      { usesLeft: 5, note: 'for a test' },
    ])
    expect((await operate({ do: 'revoke', id: value[0]!.id })).ok).toBe(true)
    expect((await operate({ do: 'revoke', id: value[0]!.id })).ok).toBe(false)
    expect((await create(undefined, { code: revoked })).status).toBe(403)
  })

  it('is stored as a hash, and nothing else is taken for one', async () => {
    const code = await issueCode(5)
    const stored = await env.DB.prepare('SELECT hash FROM creation_codes').first<string>('hash')
    expect(stored).not.toBe(code)
    for (const wrong of [
      '',
      code.slice(1),
      `${code}a`,
      stored,
      7,
      null,
      [code],
    ])
      expect((await create(undefined, { code: wrong })).status, String(wrong)).toBe(403)
    expect(await rows('rooms')).toBe(0)
  })
})

describe('the challenge of Turnstile', () => {
  async function withTurnstile(answer: () => Promise<Response>) {
    await operate({
      do: 'challenge',
      keys: { site: 'site-key', secret: 'secret-key' },
    })
    return vi.spyOn(globalThis, 'fetch').mockImplementation(answer)
  }

  it('has to be passed when the operator has set it up', async () => {
    const requests = await withTurnstile(async () => Response.json({ success: true }))
    expect((await terms()).body).toMatchObject({
      creation: { code: false, challenge: 'site-key' },
    })
    expect((await create('203.0.113.7', { challenge: 'token' })).status).toBe(201)
    expect(requests).toHaveBeenCalledOnce()
    const [url, init] = requests.mock.calls[0]!
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify')
    expect(JSON.parse(String(init?.body))).toEqual({ secret: 'secret-key', response: 'token', remoteip: '203.0.113.7' })
  })

  it('keeps out who did not pass it, without counting them', async () => {
    const requests = await withTurnstile(async () => Response.json({
      'success': false,
      'error-codes': ['invalid-input-response'],
    }))
    for (const challenge of [
      undefined,
      '',
      7,
      'x'.repeat(2049),
    ]) {
      expect(await create('203.0.113.7', { challenge })).toMatchObject({
        status: 403,
        body: { error: 'challenge_failed' },
      })
    }
    expect(requests).not.toHaveBeenCalled()
    expect(await create('203.0.113.7', { challenge: 'token' })).toMatchObject({
      status: 403,
      body: { error: 'challenge_failed' },
    })
    expect(await rows('creation_days')).toBe(0)
    expect(await rows('rooms')).toBe(0)
  })

  it('lets nobody in while it cannot be checked', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await withTurnstile(async () => {
      throw new TypeError('unreachable')
    })
    expect(await create('203.0.113.7', { challenge: 'token' })).toMatchObject({
      status: 503,
      body: { error: 'unavailable' },
    })
    expect(await rows('rooms')).toBe(0)
  })

  it('never shows the secret key', async () => {
    await withTurnstile(async () => Response.json({ success: true }))
    expect(JSON.stringify((await terms()).body)).not.toContain('secret-key')
    expect(JSON.stringify(await operate({ do: 'status' }))).not.toContain('secret-key')
  })
})

describe('a room that could not be created', () => {
  it('is not left in the directory', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(Room.prototype, 'create').mockRejectedValue(new Error('no storage'))
    expect(await create()).toMatchObject({
      status: 503,
      body: { error: 'unavailable' },
    })
    expect(await rows('rooms')).toBe(0)
  })

  it('is replaced by another one when the name belongs to something else', async () => {
    const create1 = vi.spyOn(Room.prototype, 'create').mockResolvedValueOnce({ ok: false, error: 'room_exists' })
    const reply = await create()
    expect(reply.status).toBe(201)
    expect(create1).toHaveBeenCalledTimes(2)
    expect(await rows('rooms')).toBe(1)
    expect(await exports.Room.getByName(reply.body.roomId).schemaVersion()).toBeGreaterThan(0)
  })
})
