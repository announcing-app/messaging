import type { Context } from 'hono'
import type {
  AddPasskeyOptionsResponse,
  ApiErrorCode,
  AuthFinishResponse,
  AuthOptionsResponse,
  CreateRoomResponse,
  PasskeysResponse,
  SetupFinishResponse,
  SetupOptionsResponse,
  SiteResponse,
} from '../shared/api.ts'
import type { RoomError } from './room/index.ts'
import type { RelyingParty } from './webauthn.ts'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { getCookie, setCookie } from 'hono/cookie'
import { normalizeRoomName } from '../shared/api.ts'
import { isLocation, suggestLocation } from '../shared/location.ts'
import { resolveSite } from '../shared/site.ts'
import { generateRoomId, isValidRoomId } from '../shared/subdomain.ts'
import { describeDevice } from './device.ts'
import { CHALLENGE_LIFETIME } from './room/index.ts'
import { isObject, parseAuthentication, parseRegistration, parseToken, parseWrappedKey } from './validate.ts'

export { Room } from './room/index.ts'

interface App { Bindings: Env }
type Ctx = Context<App>

const PASS_COOKIE = 'pass'
const PASS_COOKIE_MAX_AGE = 400 * 24 * 60 * 60
const MAX_BODY_SIZE = 32 * 1024
const ROOM_ID_ATTEMPTS = 5

const app = new Hono<App>()

function failure(c: Ctx, error: ApiErrorCode, status: 400 | 401 | 403 | 404 | 409 | 413 | 503) {
  return c.json({ error }, status)
}

function siteOf(c: Ctx) {
  return resolveSite(new URL(c.req.url).hostname, c.env.BASE_DOMAIN)
}

async function roomOf(c: Ctx) {
  const site = siteOf(c)
  if (site.kind !== 'room' || !isValidRoomId(site.label))
    return undefined
  const row = await c.env.DB.prepare('SELECT id FROM rooms WHERE id = ?').bind(site.label).first()
  if (!row)
    return undefined
  const rp: RelyingParty = {
    id: c.env.BASE_DOMAIN.toLowerCase(),
    origin: new URL(c.req.url).origin,
  }
  return {
    id: site.label,
    rp,
    stub: c.executionCtx.exports.Room.getByName(site.label),
  }
}

async function bodyOf(c: Ctx): Promise<Record<string, unknown> | undefined> {
  try {
    const body: unknown = await c.req.json()
    return isObject(body)
      ? body
      : undefined
  }
  catch {
    return undefined
  }
}

function passOf(c: Ctx): string | undefined {
  return parseToken(getCookie(c, PASS_COOKIE, 'host'))
}

function setPass(c: Ctx, token: string): void {
  setCookie(c, PASS_COOKIE, token, {
    prefix: 'host',
    path: '/',
    secure: true,
    httpOnly: true,
    sameSite: 'Strict',
    maxAge: PASS_COOKIE_MAX_AGE,
  })
}

app.use('/api/*', async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
})

app.use('/api/*', async (c, next) => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.header('Origin') !== new URL(c.req.url).origin)
    return failure(c, 'bad_origin', 403)
  await next()
})

app.use('/api/*', bodyLimit({
  maxSize: MAX_BODY_SIZE,
  onError: c => c.json({ error: 'too_large' satisfies ApiErrorCode }, 413),
}))

app.get('/api/site', async (c) => {
  const site = siteOf(c)
  if (site.kind === 'base') {
    return c.json<SiteResponse>({
      kind: 'base',
      location: suggestLocation(c.req.raw.cf as IncomingRequestCfProperties | undefined),
    })
  }
  const room = await roomOf(c)
  if (!room)
    return c.json<SiteResponse>({ kind: 'none' }, 404)
  const token = passOf(c)
  const { session, renew } = await room.stub.session(token)
  if (token && renew)
    setPass(c, token)
  return c.json<SiteResponse>({ kind: 'room', roomId: room.id, session })
})

app.post('/api/rooms', async (c) => {
  if (siteOf(c).kind !== 'base')
    return failure(c, 'not_found', 404)
  const body = await bodyOf(c)
  const name = normalizeRoomName(body?.name)
  const location = body?.location
  if (!name || !isLocation(location))
    return failure(c, 'bad_request', 400)

  for (let attempt = 0; attempt < ROOM_ID_ATTEMPTS; attempt++) {
    const roomId = generateRoomId()
    const inserted = await c.env.DB.prepare('INSERT INTO rooms (id, created_at, location) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
      .bind(roomId, Date.now(), location)
      .run()
    if (inserted.meta.changes !== 1)
      continue
    const created = await c.executionCtx.exports.Room.getByName(roomId, { locationHint: location }).create({ roomId, name })
    if (!created.ok)
      continue
    return c.json<CreateRoomResponse>({ roomId, setupToken: created.value.setupToken }, 201)
  }
  return failure(c, 'unavailable', 503)
})

app.post('/api/room/setup/options', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const setupToken = parseToken((await bodyOf(c))?.setupToken)
  if (!setupToken)
    return failure(c, 'setup_unavailable', 403)
  const result = await room.stub.setupOptions({ setupToken, rpId: room.rp.id })
  if (!result.ok)
    return failure(c, result.error, 403)
  return c.json<SetupOptionsResponse>({ ...result.value, expiresIn: CHALLENGE_LIFETIME })
})

app.post('/api/room/setup/finish', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const body = await bodyOf(c)
  const setupToken = parseToken(body?.setupToken)
  if (!setupToken)
    return failure(c, 'setup_unavailable', 403)
  const response = parseRegistration(body?.credential)
  const wrappedKey = parseWrappedKey(body?.wrappedKey)
  if (!response || !wrappedKey)
    return failure(c, 'bad_request', 400)
  const result = await room.stub.setupFinish({
    setupToken,
    rp: room.rp,
    response,
    wrappedKey,
    device: describeDevice(c.req.header('User-Agent')),
  })
  if (!result.ok) {
    return failure(c, result.error, result.error === 'setup_unavailable'
      ? 403
      : 400)
  }
  setPass(c, result.value.passToken)
  return c.json<SetupFinishResponse>({ session: result.value.session })
})

app.post('/api/room/auth/options', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const result = await room.stub.authOptions({
    passToken: passOf(c),
    rpId: room.rp.id,
  })
  if (!result.ok)
    return failure(c, 'room_not_found', 404)
  return c.json<AuthOptionsResponse>({ options: result.value, expiresIn: CHALLENGE_LIFETIME })
})

app.post('/api/room/auth/finish', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const response = parseAuthentication((await bodyOf(c))?.credential)
  if (!response)
    return failure(c, 'bad_request', 400)
  const result = await room.stub.authFinish({
    rp: room.rp,
    response,
    passToken: passOf(c),
    device: describeDevice(c.req.header('User-Agent')),
  })
  if (!result.ok) {
    return failure(c, result.error, result.error === 'unknown_credential'
      ? 401
      : 400)
  }
  setPass(c, result.value.passToken)
  return c.json<AuthFinishResponse>({ session: result.value.session, wrappedKey: result.value.wrappedKey })
})

const MEMBER_ERROR_STATUS = {
  not_entered: 401,
  auth_required: 403,
  passkey_limit: 409,
} as const

function memberFailure(c: Ctx, error: RoomError) {
  return failure(c, error === 'room_exists'
    ? 'unavailable'
    : error, error in MEMBER_ERROR_STATUS
    ? MEMBER_ERROR_STATUS[error as keyof typeof MEMBER_ERROR_STATUS]
    : 400)
}

app.get('/api/room/passkeys', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const result = await room.stub.passkeys(passOf(c))
  if (!result.ok)
    return memberFailure(c, result.error)
  return c.json<PasskeysResponse>(result.value)
})

app.post('/api/room/passkeys/options', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const result = await room.stub.addPasskeyOptions({
    passToken: passOf(c),
    rpId: room.rp.id,
  })
  if (!result.ok)
    return memberFailure(c, result.error)
  return c.json<AddPasskeyOptionsResponse>({ ...result.value, expiresIn: CHALLENGE_LIFETIME })
})

app.post('/api/room/passkeys/finish', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const body = await bodyOf(c)
  const response = parseRegistration(body?.credential)
  const wrappedKey = parseWrappedKey(body?.wrappedKey)
  if (!response || !wrappedKey)
    return failure(c, 'bad_request', 400)
  const result = await room.stub.addPasskeyFinish({
    passToken: passOf(c),
    rp: room.rp,
    response,
    wrappedKey,
  })
  if (!result.ok)
    return memberFailure(c, result.error)
  return c.json<PasskeysResponse>(result.value)
})

app.all('/api/*', c => failure(c, 'not_found', 404))

export default app
