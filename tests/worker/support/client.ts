import type {
  AddPasskeyOptionsResponse,
  AdminState,
  ApiErrorBody,
  AuthFinishResponse,
  AuthOptionsResponse,
  CreateRoomResponse,
  InviteFinishResponse,
  InviteOpenResponse,
  PasskeysResponse,
  SetupFinishResponse,
  SetupOptionsResponse,
  SiteResponse,
  WrappedKey,
} from '../../../src/shared/api.ts'
import type { ServerFrame } from '../../../src/shared/chat.ts'
import type { OperatorCommand, OperatorResult } from '../../../src/shared/operator.ts'
import type { SoftAuthenticator } from '../../support/authenticator/core/index.ts'
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { randomToken } from '../../../src/shared/base64url.ts'
import { newUserId } from '../../../src/shared/handle.ts'
import worker from '../../../src/worker/index.ts'
import { hashToken } from '../../../src/worker/tokens.ts'
import { SoftAuthenticator as Authenticator } from '../../support/authenticator/core/index.ts'

export const BASE_HOST = 'app.localhost'
export const BASE_ORIGIN = `http://${BASE_HOST}`
export const WRAPPED_KEY: WrappedKey = {
  keyVersion: 1,
  data: 'k'.repeat(80),
}
export const SEALED_NAME = 's'.repeat(254)
export const NO_LINKS = { terms: null, privacy: null }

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

  async fetch(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const { origin } = new URL(url)
    const jar = this.cookies.get(origin)
    return await exports.default.fetch(url, {
      method,
      headers: {
        'User-Agent': this.userAgent,
        ...(method === 'GET'
          ? {}
          : { Origin: origin }),
        ...(method === 'GET' || body instanceof FormData
          ? {}
          : { 'Content-Type': 'application/json' }),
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
        : typeof body === 'string' || body instanceof FormData
          ? body
          : JSON.stringify(body),
    })
  }

  async request<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply<T>> {
    const { origin } = new URL(url)
    const response = await this.fetch(method, url, body, headers)
    const setCookie = response.headers.getSetCookie()
    for (const cookie of setCookie) {
      const [pair] = cookie.split(';')
      const [name, value] = pair!.split('=')
      const target = this.cookies.get(origin) ?? new Map<string, string>()
      if (/;\s*Max-Age=0/i.test(cookie))
        target.delete(name!)
      else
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

export interface TestRoom {
  roomId: string
  setupToken: string
}

export async function createRoom(browser: Browser, name = 'Test room', location = 'apac'): Promise<TestRoom> {
  const setupToken = randomToken()
  const reply = await browser.post<CreateRoomResponse>(`${BASE_ORIGIN}/api/rooms`, { name, location, setupToken })
  if (reply.status !== 201)
    throw new Error(`Room creation failed with ${reply.status}`)
  return { roomId: reply.body.roomId, setupToken }
}

export async function setUp(browser: Browser, authenticator: SoftAuthenticator, room: TestRoom): Promise<Reply<SetupFinishResponse>> {
  const origin = roomOrigin(room.roomId)
  const options = await browser.post<SetupOptionsResponse>(`${origin}/api/room/setup/options`, { setupToken: room.setupToken })
  const credential = await authenticator.create(origin, options.body.options)
  return await browser.post<SetupFinishResponse>(`${origin}/api/room/setup/finish`, {
    setupToken: room.setupToken,
    credential,
    wrappedKey: WRAPPED_KEY,
    name: SEALED_NAME,
  })
}

export async function openRoom(browser: Browser, authenticator: SoftAuthenticator, name?: string): Promise<TestRoom> {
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

export const SEALED_PASSPHRASE = 'p'.repeat(574)

export interface TestInvite {
  userId: string
  inviteId: string
  verifier: string
  wrappedKey: WrappedKey
}

export function newInvite(userId: string = newUserId()): TestInvite {
  return {
    userId,
    inviteId: randomToken(),
    verifier: randomToken(),
    wrappedKey: {
      keyVersion: 1,
      data: randomToken(60),
    },
  }
}

export function adminState(browser: Browser, roomId: string): Promise<Reply<AdminState & ApiErrorBody>> {
  return browser.get<AdminState & ApiErrorBody>(`${roomOrigin(roomId)}/api/room/admin`)
}

export function setPassphrase(browser: Browser, roomId: string, passphrase: string = SEALED_PASSPHRASE): Promise<Reply<AdminState & ApiErrorBody>> {
  return browser.post<AdminState & ApiErrorBody>(`${roomOrigin(roomId)}/api/room/admin/passphrase`, { passphrase })
}

export function sendInvite(browser: Browser, roomId: string, invite: TestInvite, name: string | null = SEALED_NAME): Promise<Reply<AdminState & ApiErrorBody>> {
  return browser.post<AdminState & ApiErrorBody>(`${roomOrigin(roomId)}/api/room/admin/invites`, name === null
    ? invite
    : { ...invite, name })
}

export async function invite(browser: Browser, roomId: string, userId?: string): Promise<TestInvite> {
  const created = newInvite(userId)
  const reply = await sendInvite(browser, roomId, created, userId
    ? null
    : SEALED_NAME)
  if (reply.status !== 201)
    throw new Error(`Invitation failed with ${reply.status}`)
  return created
}

export function openInvite(browser: Browser, roomId: string, target: Pick<TestInvite, 'inviteId' | 'verifier'>): Promise<Reply<InviteOpenResponse & ApiErrorBody>> {
  return browser.post<InviteOpenResponse & ApiErrorBody>(`${roomOrigin(roomId)}/api/room/invite/open`, {
    inviteId: target.inviteId,
    verifier: target.verifier,
  })
}

export async function join(browser: Browser, authenticator: SoftAuthenticator, roomId: string, target: Pick<TestInvite, 'inviteId' | 'verifier'>, wrappedKey: WrappedKey = WRAPPED_KEY): Promise<Reply<InviteFinishResponse & ApiErrorBody>> {
  const origin = roomOrigin(roomId)
  const opened = await openInvite(browser, roomId, target)
  if (opened.status !== 200)
    return opened as unknown as Reply<InviteFinishResponse & ApiErrorBody>
  const credential = await authenticator.create(origin, opened.body.options)
  return await browser.post<InviteFinishResponse & ApiErrorBody>(`${origin}/api/room/invite/finish`, {
    inviteId: target.inviteId,
    verifier: target.verifier,
    credential,
    wrappedKey,
  })
}

export function admin(browser: Browser, roomId: string, action: string, body: unknown): Promise<Reply<AdminState & ApiErrorBody>> {
  return browser.post<AdminState & ApiErrorBody>(`${roomOrigin(roomId)}/api/room/admin/${action}`, body)
}

export interface TestMember {
  browser: Browser
  authenticator: SoftAuthenticator
  userId: string
}

export async function addMember(adminBrowser: Browser, roomId: string): Promise<TestMember> {
  const created = await invite(adminBrowser, roomId)
  const member = {
    browser: new Browser(),
    authenticator: new Authenticator(),
    userId: created.userId,
  }
  const reply = await join(member.browser, member.authenticator, roomId, created)
  if (reply.status !== 200)
    throw new Error(`Joining failed with ${reply.status}`)
  return member
}

export class ChatSocket {
  readonly #socket: WebSocket
  readonly #frames: ServerFrame[] = []
  readonly #waiting: ((frame: ServerFrame) => void)[] = []
  readonly closed: Promise<number>

  constructor(socket: WebSocket) {
    this.#socket = socket
    this.closed = new Promise((resolve) => {
      socket.addEventListener('close', event => resolve(event.code))
    })
    socket.addEventListener('message', (event) => {
      const frame = JSON.parse(String(event.data)) as ServerFrame
      const waiter = this.#waiting.shift()
      if (waiter)
        waiter(frame)
      else
        this.#frames.push(frame)
    })
    socket.accept()
  }

  next(): Promise<ServerFrame> {
    const frame = this.#frames.shift()
    return frame
      ? Promise.resolve(frame)
      : new Promise(resolve => this.#waiting.push(resolve))
  }

  async expect<T extends ServerFrame['t']>(type: T): Promise<Extract<ServerFrame, { t: T }>> {
    const frame = await this.next()
    if (frame.t !== type)
      throw new Error(`Expected a "${type}" frame, received ${JSON.stringify(frame)}`)
    return frame as Extract<ServerFrame, { t: T }>
  }

  pending(): number {
    return this.#frames.length
  }

  send(frame: unknown): void {
    this.#socket.send(typeof frame === 'string'
      ? frame
      : JSON.stringify(frame))
  }

  close(): void {
    this.#socket.close()
  }
}

export async function upgrade(browser: Browser, roomId: string, options: { rev?: number, room?: string, member?: string, origin?: string } = {}): Promise<Response> {
  const origin = roomOrigin(roomId)
  const jar = browser.cookies.get(origin)
  const url = new URL('/api/room/socket', origin)
  if (options.rev !== undefined)
    url.searchParams.set('rev', String(options.rev))
  if (options.room !== undefined)
    url.searchParams.set('room', options.room)
  if (options.member !== undefined)
    url.searchParams.set('member', options.member)
  return await exports.default.fetch(url.href, {
    headers: {
      'Upgrade': 'websocket',
      'Origin': options.origin ?? origin,
      'User-Agent': browser.userAgent,
      ...(jar?.size
        ? {
            Cookie: [
              ...jar,
            ].map(([name, value]) => `${name}=${value}`).join('; '),
          }
        : {}),
    },
  })
}

export async function connect(browser: Browser, roomId: string, rev?: number): Promise<ChatSocket> {
  const response = await upgrade(browser, roomId, { rev })
  if (response.status !== 101 || !response.webSocket)
    throw new Error(`The socket was refused with ${response.status}`)
  return new ChatSocket(response.webSocket)
}

export function sealedBody(seed = 'b'): string {
  return seed.repeat(88)
}

export function messageId(): string {
  return randomToken(16)
}

export function sealedBytes(size: number, seed = 7): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size).fill(seed)
  bytes[0] = 1
  return bytes
}

export interface TestImage {
  id: string
  body: string
  thumbnail: Uint8Array<ArrayBuffer>
  image: Uint8Array<ArrayBuffer>
}

export function newImage(input: Partial<TestImage> = {}): TestImage {
  return {
    id: messageId(),
    body: 'i'.repeat(124),
    thumbnail: sealedBytes(300, 3),
    image: sealedBytes(2000, 5),
    ...input,
  }
}

export function sendImage(browser: Browser, roomId: string, image: TestImage): Promise<Reply<ApiErrorBody>> {
  const form = new FormData()
  form.set('id', image.id)
  form.set('body', image.body)
  form.set('thumbnail', new Blob([image.thumbnail]))
  form.set('image', new Blob([image.image]))
  return browser.post<ApiErrorBody>(`${roomOrigin(roomId)}/api/room/images`, form)
}

export async function operate(command: OperatorCommand | string): Promise<OperatorResult> {
  const id = randomToken(16)
  await env.DB.prepare('INSERT INTO operations (id, command, requested_at) VALUES (?, ?, ?)').bind(id, typeof command === 'string'
    ? command
    : JSON.stringify(command), Date.now()).run()
  const reply = await new Browser().post(`${BASE_ORIGIN}/api/operations`)
  if (reply.status !== 200 || JSON.stringify(reply.body) !== '{}')
    throw new Error('The operations were not run')
  const result = await env.DB.prepare('SELECT result FROM operations WHERE id = ?').bind(id).first<string>('result')
  return JSON.parse(result!) as OperatorResult
}

export async function issueCode(uses = 1, lifetime = 60 * 60 * 1000): Promise<string> {
  const code = randomToken(16)
  const result = await operate({
    do: 'issue',
    hash: await hashToken(code),
    uses,
    expiresAt: Date.now() + lifetime,
    note: 'for a test',
  })
  if (!result.ok)
    throw new Error(result.error)
  return code
}

export async function runSchedule(now = Date.now()): Promise<void> {
  const context = createExecutionContext()
  await worker.scheduled(createScheduledController({
    scheduledTime: new Date(now),
  }), env, context)
  await waitOnExecutionContext(context)
}
