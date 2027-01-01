import type {
  AddPasskeyOptionsResponse,
  AuthFinishResponse,
  AuthOptionsResponse,
  CreateRoomResponse,
  PasskeysResponse,
  SetupFinishResponse,
  SetupOptionsResponse,
  SiteResponse,
  WrappedKey,
} from '../../../src/shared/api.ts'
import type { SoftAuthenticator } from '../../support/authenticator/core/index.ts'
import { exports } from 'cloudflare:workers'

export const BASE_HOST = 'app.localhost'
export const BASE_ORIGIN = `http://${BASE_HOST}`
export const WRAPPED_KEY: WrappedKey = {
  keyVersion: 1,
  data: 'k'.repeat(80),
}

export function roomOrigin(roomId: string): string {
  return `http://${roomId}.${BASE_HOST}`
}

export interface Reply<T> {
  status: number
  body: T
  setCookie: string[]
}

export class Browser {
  readonly cookies = new Map<string, Map<string, string>>()
  userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1'

  async request<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply<T>> {
    const { origin } = new URL(url)
    const jar = this.cookies.get(origin)
    const response = await exports.default.fetch(url, {
      method,
      headers: {
        'User-Agent': this.userAgent,
        ...(method === 'GET'
          ? {}
          : { 'Origin': origin, 'Content-Type': 'application/json' }),
        ...(jar?.size
          ? {
              Cookie: [
                ...jar,
              ].map(([name, value]) => `${name}=${value}`).join('; '),
            }
          : {}),
        ...headers,
      },
      body: body === undefined
        ? undefined
        : typeof body === 'string'
          ? body
          : JSON.stringify(body),
    })
    const setCookie = response.headers.getSetCookie()
    for (const cookie of setCookie) {
      const [pair] = cookie.split(';')
      const [name, value] = pair!.split('=')
      const target = this.cookies.get(origin) ?? new Map<string, string>()
      target.set(name!, value!)
      this.cookies.set(origin, target)
    }
    return { status: response.status, body: await response.json() as T, setCookie }
  }

  get<T>(url: string): Promise<Reply<T>> {
    return this.request<T>('GET', url)
  }

  post<T>(url: string, body: unknown = {}, headers?: Record<string, string>): Promise<Reply<T>> {
    return this.request<T>('POST', url, body, headers)
  }

  pass(roomId: string): string | undefined {
    return this.cookies.get(roomOrigin(roomId))?.get('__Host-pass')
  }

  forget(roomId: string): void {
    this.cookies.delete(roomOrigin(roomId))
  }

  site(roomId: string): Promise<Reply<SiteResponse>> {
    return this.get<SiteResponse>(`${roomOrigin(roomId)}/api/site`)
  }
}

export async function createRoom(browser: Browser, name = 'Test room', location = 'apac'): Promise<CreateRoomResponse> {
  const reply = await browser.post<CreateRoomResponse>(`${BASE_ORIGIN}/api/rooms`, { name, location })
  if (reply.status !== 201)
    throw new Error(`Room creation failed with ${reply.status}`)
  return reply.body
}

export async function setUp(browser: Browser, authenticator: SoftAuthenticator, room: CreateRoomResponse): Promise<Reply<SetupFinishResponse>> {
  const origin = roomOrigin(room.roomId)
  const options = await browser.post<SetupOptionsResponse>(`${origin}/api/room/setup/options`, { setupToken: room.setupToken })
  const credential = await authenticator.create(origin, options.body.options)
  return await browser.post<SetupFinishResponse>(`${origin}/api/room/setup/finish`, {
    setupToken: room.setupToken,
    credential,
    wrappedKey: WRAPPED_KEY,
  })
}

export async function openRoom(browser: Browser, authenticator: SoftAuthenticator, name?: string): Promise<CreateRoomResponse> {
  const room = await createRoom(browser, name)
  const reply = await setUp(browser, authenticator, room)
  if (reply.status !== 200)
    throw new Error(`Room setup failed with ${reply.status}`)
  return room
}

export async function enter(browser: Browser, authenticator: SoftAuthenticator, roomId: string): Promise<Reply<AuthFinishResponse>> {
  const origin = roomOrigin(roomId)
  const options = await browser.post<AuthOptionsResponse>(`${origin}/api/room/auth/options`)
  const credential = await authenticator.get(origin, options.body.options)
  return await browser.post<AuthFinishResponse>(`${origin}/api/room/auth/finish`, { credential })
}

export async function addPasskey(browser: Browser, authenticator: SoftAuthenticator, roomId: string, wrappedKey: WrappedKey = WRAPPED_KEY): Promise<Reply<PasskeysResponse>> {
  const origin = roomOrigin(roomId)
  const options = await browser.post<AddPasskeyOptionsResponse>(`${origin}/api/room/passkeys/options`)
  if (options.status !== 200)
    return options as unknown as Reply<PasskeysResponse>
  const credential = await authenticator.create(origin, options.body.options)
  return await browser.post<PasskeysResponse>(`${origin}/api/room/passkeys/finish`, { credential, wrappedKey })
}
