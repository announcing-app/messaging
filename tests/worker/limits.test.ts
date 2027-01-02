import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { namesNoMaker } from '../../src/worker/webauthn.ts'
import { encodeCbor } from '../support/authenticator/core/cbor.ts'
import { SoftAuthenticator, toBase64Url } from '../support/authenticator/core/index.ts'
import { BASE_ORIGIN, Browser, openRoom, operate, roomOrigin } from './support/client.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('a network that asks too much', () => {
  it('is told to slow down, whatever it asks for', async () => {
    const browser = new Browser()
    const limit = vi.spyOn(env.REQUESTS, 'limit').mockResolvedValue({ success: false })
    const headers = { 'CF-Connecting-IP': '2001:db8:1:2:3:4:5:6' }
    for (const [method, path, body] of [
      ['GET', 'site', undefined],
      ['POST', 'operations', {}],
      ['POST', 'room/auth/options', {}],
    ] as const) {
      expect(await browser.request(method, `${BASE_ORIGIN}/api/${path}`, body, headers), path).toMatchObject({
        status: 429,
        body: { error: 'slow_down' },
      })
    }
    expect(limit.mock.calls.map(([options]) => options.key)).toEqual(Array.from({ length: 3 }).fill('2001:db8:1:2::/64'))
    limit.mockResolvedValue({ success: true })
    expect((await browser.request('GET', `${BASE_ORIGIN}/api/site`, undefined, headers)).status).toBe(200)
  })
})

describe('the directory', () => {
  it('is asked once for what a page needs, and again after five seconds', async () => {
    const now = Date.now()
    const clock = (time: number) => vi.useFakeTimers({
      now: time,
      toFake: ['Date'],
    })
    clock(now)
    const owner = new Browser()
    const { roomId } = await openRoom(owner, new SoftAuthenticator())
    await operate({ do: 'status' })
    await owner.site(roomId)
    const prepare = vi.spyOn(env.DB, 'prepare')
    const lookups = () => prepare.mock.calls.filter(([sql]) => sql.includes('FROM rooms WHERE id')).length
    const passkeys = () => owner.get(`${roomOrigin(roomId)}/api/room/passkeys`)
    clock(now + 4999)
    for (let i = 0; i < 5; i++)
      expect((await passkeys()).status).toBe(200)
    expect(lookups()).toBe(0)
    clock(now + 5000)
    expect((await passkeys()).status).toBe(200)
    expect(lookups()).toBe(1)

    await owner.site(roomId)
    expect(lookups()).toBe(2)
    await operate({ do: 'delete', room: roomId })
    expect((await passkeys()).status).toBe(404)
  })
})

describe('a new passkey', () => {
  const object = (format: string, statement: [string, string][]) => toBase64Url(encodeCbor(new Map<string, string | Map<string, string>>([
    ['fmt', format],
    [
      'attStmt',
      new Map(statement),
    ],
    ['authData', 'x'],
  ])))

  it('is accepted only when nothing about its maker has to be looked up', () => {
    expect(namesNoMaker(object('none', []))).toBe(true)
    expect(namesNoMaker(object('packed', [
      ['alg', 'ES256'],
    ]))).toBe(true)
    expect(namesNoMaker(object('packed', [
      ['x5c', 'certificates'],
    ]))).toBe(false)
    for (const format of [
      'android-key',
      'android-safetynet',
      'apple',
      'fido-u2f',
      'tpm',
    ])
      expect(namesNoMaker(object(format, [])), format).toBe(false)
    expect(namesNoMaker('bm90IGNib3I')).toBe(false)
  })
})
