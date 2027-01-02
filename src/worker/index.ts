import type { Context } from 'hono'
import type {
  AddPasskeyOptionsResponse,
  AdminState,
  ApiErrorBody,
  ApiErrorCode,
  AuthFinishResponse,
  AuthOptionsResponse,
  CreateRoomResponse,
  IconResponse,
  InviteFinishResponse,
  InviteOpenResponse,
  InvitePeekResponse,
  PassesResponse,
  PasskeysResponse,
  ProfileRequest,
  ProfileResponse,
  RoomSession,
  SetupFinishResponse,
  SetupOptionsResponse,
  SiteResponse,
} from '../shared/api.ts'
import type { ImagesResponse } from '../shared/images.ts'
import type { PushKeyResponse } from '../shared/push.ts'
import type { ImagePart, SealedImage } from './room/images.ts'
import type { Result, Room } from './room/index.ts'
import type { RelyingParty } from './webauthn.ts'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { DELETE_LIMIT, normalizeRoomName, SEALED_ICON_PATTERN, SEALED_NAME_PATTERN, SEALED_PASSPHRASE_PATTERN } from '../shared/api.ts'
import { isMessageId, SEALED_MESSAGE_MAX_LENGTH, SEALED_MESSAGE_PATTERN } from '../shared/chat.ts'
import { isUserId } from '../shared/handle.ts'
import { SEALED_IMAGE_MAX_SIZE, SEALED_THUMBNAIL_MAX_SIZE } from '../shared/images.ts'
import { isLocation, suggestLocation } from '../shared/location.ts'
import { resolveSite } from '../shared/site.ts'
import { generateRoomId, isValidRoomId } from '../shared/subdomain.ts'
import { describeDevice } from './device.ts'
import { roomManifest } from './manifest.ts'
import { CHALLENGE_LIFETIME } from './room/index.ts'
import { isObject, parseAuthentication, parsePush, parseRegistration, parseSealed, parseSealedBytes, parseToken, parseWrappedKey } from './validate.ts'

export { Room } from './room/index.ts'

interface App { Bindings: Env }
type Ctx = Context<App>

const PASS_COOKIE = 'pass'
const PASS_COOKIE_MAX_AGE = 400 * 24 * 60 * 60
const MAX_BODY_SIZE = 32 * 1024
const FORM_OVERHEAD = 4 * 1024
const MAX_IMAGE_BODY_SIZE = SEALED_IMAGE_MAX_SIZE + SEALED_THUMBNAIL_MAX_SIZE + SEALED_MESSAGE_MAX_LENGTH + FORM_OVERHEAD
const IMAGES_PATH = '/api/room/images'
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

function clearPass(c: Ctx): void {
  deleteCookie(c, PASS_COOKIE, {
    prefix: 'host',
    path: '/',
    secure: true,
  })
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

async function sessionOf(c: Ctx, stub: DurableObjectStub<Room>): Promise<RoomSession | null> {
  const token = passOf(c)
  const { session, renew } = await stub.session(token)
  if (token && renew)
    setPass(c, token)
  return session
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

function limitBody(maxSize: number) {
  return bodyLimit({
    maxSize,
    onError: c => c.json({ error: 'too_large' satisfies ApiErrorCode }, 413),
  })
}

const limitSmallBody = limitBody(MAX_BODY_SIZE)
const limitImageBody = limitBody(MAX_IMAGE_BODY_SIZE)

app.use('/api/*', (c, next) => c.req.path === IMAGES_PATH
  ? limitImageBody(c, next)
  : limitSmallBody(c, next))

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
  return c.json<SiteResponse>({ kind: 'room', roomId: room.id, session: await sessionOf(c, room.stub) })
})

app.get('/api/room/manifest', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const session = await sessionOf(c, room.stub)
  if (!session)
    return failure(c, 'not_entered', 401)
  return c.json(roomManifest(session.roomName), 200, { 'Content-Type': 'application/manifest+json' })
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

const ROOM_ERROR_STATUS: Partial<Record<ApiErrorCode, 401 | 403 | 404 | 409>> = {
  not_found: 404,
  not_entered: 401,
  auth_required: 403,
  forbidden: 403,
  wrong_passphrase: 403,
  invite_unavailable: 404,
  joining_paused: 403,
  passkey_limit: 409,
  passphrase_required: 409,
  member_limit: 409,
  last_admin: 409,
  duplicate: 409,
  storage_full: 409,
  push_expired: 409,
}

function roomFailure(c: Ctx, result: Extract<Result<unknown>, { ok: false }>) {
  const error: ApiErrorCode = result.error === 'room_exists'
    ? 'unavailable'
    : result.error
  const body: ApiErrorBody = result.remaining === undefined
    ? { error }
    : { error, remaining: result.remaining }
  return c.json(body, ROOM_ERROR_STATUS[error] ?? 400)
}

app.get('/api/room/passkeys', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const result = await room.stub.passkeys(passOf(c))
  if (!result.ok)
    return roomFailure(c, result)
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
    return roomFailure(c, result)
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
    return roomFailure(c, result)
  return c.json<PasskeysResponse>(result.value)
})

function parsePassId(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined
}

function parseUserId(value: unknown): string | undefined {
  return isUserId(value)
    ? value
    : undefined
}

function adminAction<T>(
  path: string,
  parse: (body: Record<string, unknown>) => T | undefined,
  act: (stub: DurableObjectStub<Room>, passToken: string | undefined, input: T) => Promise<Result<AdminState>>,
  status: 200 | 201 = 200,
): void {
  app.post(path, async (c) => {
    const room = await roomOf(c)
    if (!room)
      return failure(c, 'room_not_found', 404)
    const body = await bodyOf(c)
    const input = body && parse(body)
    if (input === undefined)
      return failure(c, 'bad_request', 400)
    const result = await act(room.stub, passOf(c), input)
    if (!result.ok)
      return roomFailure(c, result)
    return c.json<AdminState>(result.value, status)
  })
}

app.get('/api/room/admin', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const result = await room.stub.adminState(passOf(c))
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<AdminState>(result.value)
})

adminAction(
  '/api/room/admin/passphrase',
  body => parseSealed(body.passphrase, SEALED_PASSPHRASE_PATTERN),
  (stub, passToken, passphrase) => stub.setPassphrase({ passToken, passphrase }),
)

adminAction(
  '/api/room/admin/invites',
  (body) => {
    const userId = parseUserId(body.userId)
    const name = body.name === undefined
      ? undefined
      : parseSealed(body.name, SEALED_NAME_PATTERN)
    const inviteId = parseToken(body.inviteId)
    const verifier = parseToken(body.verifier)
    const wrappedKey = parseWrappedKey(body.wrappedKey)
    if (!userId || (body.name !== undefined && !name) || !inviteId || !verifier || !wrappedKey)
      return undefined
    return {
      userId,
      name,
      inviteId,
      verifier,
      wrappedKey,
    }
  },
  (stub, passToken, input) => stub.invite({ passToken, ...input }),
  201,
)

adminAction(
  '/api/room/admin/invites/revoke',
  body => parseUserId(body.userId),
  (stub, passToken, userId) => stub.revokeInvite({ passToken, userId }),
)

adminAction(
  '/api/room/admin/members/rename',
  (body) => {
    const userId = parseUserId(body.userId)
    const name = parseSealed(body.name, SEALED_NAME_PATTERN)
    return userId && name
      ? { userId, name }
      : undefined
  },
  (stub, passToken, input) => stub.renameMember({ passToken, ...input }),
)

adminAction(
  '/api/room/admin/members/suspend',
  body => parseUserId(body.userId),
  (stub, passToken, userId) => stub.suspendMember({ passToken, userId }),
)

adminAction(
  '/api/room/admin/members/role',
  (body) => {
    const userId = parseUserId(body.userId)
    return userId && typeof body.admin === 'boolean'
      ? { userId, admin: body.admin }
      : undefined
  },
  (stub, passToken, input) => stub.setRole({ passToken, ...input }),
)

adminAction(
  '/api/room/admin/passes/revoke',
  (body) => {
    const userId = parseUserId(body.userId)
    const passId = parsePassId(body.passId)
    return userId && passId
      ? { userId, passId }
      : undefined
  },
  (stub, passToken, input) => stub.revokeMemberPass({ passToken, ...input }),
)

adminAction(
  '/api/room/admin/joining',
  body => typeof body.paused === 'boolean'
    ? body.paused
    : undefined,
  (stub, passToken, paused) => stub.setJoining({ passToken, paused }),
)

app.get('/api/room/socket', async (c) => {
  const url = new URL(c.req.url)
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket')
    return failure(c, 'bad_request', 400)
  if (c.req.header('Origin') !== url.origin)
    return failure(c, 'bad_origin', 403)
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const headers = new Headers({ Upgrade: 'websocket' })
  const passToken = passOf(c)
  if (passToken)
    headers.set('X-Pass', passToken)
  return await room.stub.fetch(new Request(url, { headers }))
})

app.get('/api/room/passes', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const result = await room.stub.passes(passOf(c))
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<PassesResponse>(result.value)
})

app.post('/api/room/passes/revoke', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const passId = parsePassId((await bodyOf(c))?.passId)
  if (!passId)
    return failure(c, 'bad_request', 400)
  const result = await room.stub.revokePass({
    passToken: passOf(c),
    passId,
  })
  if (!result.ok)
    return roomFailure(c, result)
  if (result.value.ended)
    clearPass(c)
  return c.json<PassesResponse>({ passes: result.value.passes })
})

app.post('/api/room/messages/delete', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const ids = (await bodyOf(c))?.ids
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > DELETE_LIMIT || !ids.every(isMessageId) || new Set(ids).size !== ids.length)
    return failure(c, 'bad_request', 400)
  const result = await room.stub.deleteMessages({
    passToken: passOf(c),
    ids,
  })
  if (!result.ok)
    return roomFailure(c, result)
  return c.json({})
})

async function imageOf(c: Ctx): Promise<SealedImage | undefined> {
  let form: FormData
  try {
    form = await c.req.formData()
  }
  catch {
    return undefined
  }
  const id = form.get('id')
  const body = parseSealed(form.get('body'), SEALED_MESSAGE_PATTERN)
  const thumbnail = await parseSealedBytes(form.get('thumbnail'), SEALED_THUMBNAIL_MAX_SIZE)
  const image = await parseSealedBytes(form.get('image'), SEALED_IMAGE_MAX_SIZE)
  return isMessageId(id) && body && thumbnail && image
    ? {
        id,
        body,
        thumbnail,
        image,
      }
    : undefined
}

app.post(IMAGES_PATH, async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const image = await imageOf(c)
  if (!image)
    return failure(c, 'bad_request', 400)
  const result = await room.stub.addImage({
    passToken: passOf(c),
    ...image,
  })
  if (!result.ok)
    return roomFailure(c, result)
  return c.json({})
})

app.get(IMAGES_PATH, async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const query = c.req.query('before')
  const before = query === undefined
    ? undefined
    : Number(query)
  if (before !== undefined && !(Number.isSafeInteger(before) && before > 0))
    return failure(c, 'bad_request', 400)
  const result = await room.stub.images({
    passToken: passOf(c),
    before,
  })
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<ImagesResponse>(result.value)
})

function imageRoute(path: string, part: ImagePart): void {
  app.get(path, async (c) => {
    const room = await roomOf(c)
    if (!room)
      return failure(c, 'room_not_found', 404)
    const id = c.req.param('id')
    if (!isMessageId(id))
      return failure(c, 'bad_request', 400)
    const result = await room.stub.image({
      passToken: passOf(c),
      id,
      part,
    })
    if (!result.ok)
      return roomFailure(c, result)
    return c.body(result.value, 200, { 'Content-Type': 'application/octet-stream' })
  })
}

imageRoute(`${IMAGES_PATH}/:id`, 'image')
imageRoute(`${IMAGES_PATH}/:id/thumbnail`, 'thumbnail')

app.get('/api/room/profile', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const result = await room.stub.profile(passOf(c))
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<ProfileResponse>(result.value)
})

app.post('/api/room/profile', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const body = await bodyOf(c)
  if (!body)
    return failure(c, 'bad_request', 400)
  const profile: ProfileRequest = {}
  for (const [field, pattern] of [
    ['displayName', SEALED_NAME_PATTERN],
    ['icon', SEALED_ICON_PATTERN],
  ] as const) {
    const value = body[field]
    if (value === undefined)
      continue
    const sealed = value === null
      ? null
      : parseSealed(value, pattern)
    if (sealed === undefined)
      return failure(c, 'bad_request', 400)
    profile[field] = sealed
  }
  if (profile.displayName === undefined && profile.icon === undefined)
    return failure(c, 'bad_request', 400)
  const result = await room.stub.setProfile({
    passToken: passOf(c),
    profile,
  })
  if (!result.ok)
    return roomFailure(c, result)
  return c.json({})
})

app.get('/api/room/icons/:userId', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const userId = c.req.param('userId')
  if (!isUserId(userId))
    return failure(c, 'bad_request', 400)
  const result = await room.stub.icon({
    passToken: passOf(c),
    userId,
  })
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<IconResponse>(result.value)
})

app.get('/api/room/push', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const result = await room.stub.pushKey(passOf(c))
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<PushKeyResponse>(result.value)
})

app.post('/api/room/push', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const body = await bodyOf(c)
  const subscription = body && await parsePush(body, c.env.PUSH_HOSTS.split(' '))
  if (!subscription)
    return failure(c, 'bad_request', 400)
  const result = await room.stub.savePush({
    passToken: passOf(c),
    origin: room.rp.origin,
    subscription,
  })
  if (!result.ok)
    return roomFailure(c, result)
  return c.json({})
})

app.post('/api/room/push/remove', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const result = await room.stub.removePush(passOf(c))
  if (!result.ok)
    return roomFailure(c, result)
  return c.json({})
})

app.post('/api/room/leave', async (c) => {
  const room = await roomOf(c)
  if (!room)
    return failure(c, 'room_not_found', 404)
  const result = await room.stub.leave(passOf(c))
  if (!result.ok)
    return roomFailure(c, result)
  clearPass(c)
  return c.json({})
})

app.post('/api/room/invite/peek', async (c) => {
  const room = await roomOf(c)
  const inviteId = parseToken((await bodyOf(c))?.inviteId)
  if (!room || !inviteId)
    return failure(c, 'invite_unavailable', 404)
  const result = await room.stub.invitePeek(inviteId)
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<InvitePeekResponse>(result.value)
})

app.post('/api/room/invite/open', async (c) => {
  const room = await roomOf(c)
  const body = await bodyOf(c)
  const inviteId = parseToken(body?.inviteId)
  const verifier = parseToken(body?.verifier)
  if (!room || !inviteId || !verifier)
    return failure(c, 'invite_unavailable', 404)
  const result = await room.stub.inviteOpen({ inviteId, verifier, rpId: room.rp.id })
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<InviteOpenResponse>({ ...result.value, expiresIn: CHALLENGE_LIFETIME })
})

app.post('/api/room/invite/finish', async (c) => {
  const room = await roomOf(c)
  const body = await bodyOf(c)
  const inviteId = parseToken(body?.inviteId)
  const verifier = parseToken(body?.verifier)
  if (!room || !inviteId || !verifier)
    return failure(c, 'invite_unavailable', 404)
  const response = parseRegistration(body?.credential)
  const wrappedKey = parseWrappedKey(body?.wrappedKey)
  if (!response || !wrappedKey)
    return failure(c, 'bad_request', 400)
  const result = await room.stub.inviteFinish({
    inviteId,
    verifier,
    rp: room.rp,
    response,
    wrappedKey,
    device: describeDevice(c.req.header('User-Agent')),
  })
  if (!result.ok)
    return roomFailure(c, result)
  setPass(c, result.value.passToken)
  return c.json<InviteFinishResponse>({ session: result.value.session })
})

app.all('/api/*', c => failure(c, 'not_found', 404))

export default app
