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
  RoomAddressResponse,
  RoomSession,
  SetupFinishResponse,
  SetupOptionsResponse,
  SiteResponse,
} from '../shared/api.ts'
import type { CloseReason, ServerFrame } from '../shared/chat.ts'
import type { ImagesResponse } from '../shared/images.ts'
import type { RoomLocation } from '../shared/location.ts'
import type { PushKeyResponse } from '../shared/push.ts'
import type { Admission } from './creation.ts'
import type { ImagePart, SealedImage } from './room/images.ts'
import type { PassClaim, Result, Room } from './room/index.ts'
import type { RelyingParty } from './webauthn.ts'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { routePath } from 'hono/route'
import { DELETE_LIMIT, normalizeRoomName, SEALED_ICON_PATTERN, SEALED_NAME_PATTERN, SEALED_PASSPHRASE_PATTERN } from '../shared/api.ts'
import { CLOSE_CODES, isMessageId, SEALED_MESSAGE_MAX_LENGTH, SEALED_MESSAGE_PATTERN } from '../shared/chat.ts'
import { isUserId } from '../shared/handle.ts'
import { SEALED_IMAGE_MAX_SIZE, SEALED_THUMBNAIL_MAX_SIZE } from '../shared/images.ts'
import { isLocation, suggestLocation } from '../shared/location.ts'
import { SEALED_PREVIEW_PATTERN } from '../shared/push.ts'
import { resolveSite } from '../shared/site.ts'
import { generateRoomId, isValidRoomId } from '../shared/subdomain.ts'
import { networksOf } from './address.ts'
import { admit, alertOperator, returnCode, tidyCreation } from './creation.ts'
import { describeDevice } from './device.ts'
import { addEntry, findEntry, findSetup, forgetEntries, recallEntry, removeEntry } from './directory.ts'
import { logProblem } from './log.ts'
import { roomManifest } from './manifest.ts'
import { runOperations, tidyOperations } from './operator.ts'
import { CHALLENGE_LIFETIME } from './room/index.ts'
import { readSettings } from './settings.ts'
import { hashToken } from './tokens.ts'
import { visitRooms } from './upkeep.ts'
import { isObject, parseAuthentication, parsePush, parseRegistration, parseSealed, parseSealedBytes, parseToken, parseWrappedKey } from './validate.ts'

export { Room } from './room/index.ts'

type Place =
  | { kind: 'base' }
  | { kind: 'room', id: string }
  | { kind: 'moved', label: string }
  | { kind: 'none' }

interface App {
  Bindings: Env
  Variables: { place?: Promise<Place> }
}
type Ctx = Context<App>

const ANSWER_HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': `default-src 'none'; frame-ancestors 'none'`,
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
}
const PASS_COOKIE = 'pass'
const PASS_COOKIE_MAX_AGE = 400 * 24 * 60 * 60
const MAX_BODY_SIZE = 32 * 1024
const FORM_OVERHEAD = 4 * 1024
const MAX_IMAGE_BODY_SIZE = SEALED_IMAGE_MAX_SIZE + SEALED_THUMBNAIL_MAX_SIZE + SEALED_MESSAGE_MAX_LENGTH + FORM_OVERHEAD
const IMAGES_PATH = '/api/room/images'
const ROOM_ID_ATTEMPTS = 5

const app = new Hono<App>()

function failure(c: Ctx, error: ApiErrorCode, status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 503) {
  return c.json({ error }, status)
}

function siteOf(c: Ctx) {
  return resolveSite(new URL(c.req.url).hostname, c.env.BASE_DOMAIN)
}

async function findPlace(c: Ctx, find: typeof findEntry): Promise<Place> {
  const site = siteOf(c)
  if (site.kind !== 'room')
    return site
  const entry = await find(c.env.DB, site.label)
  if (!entry)
    return { kind: 'none' }
  const label = entry.alias ?? entry.id
  return label === site.label
    ? { kind: 'room', id: entry.id }
    : { kind: 'moved', label }
}

function placeOf(c: Ctx): Promise<Place> {
  const known = c.get('place')
  if (known)
    return known
  const place = findPlace(c, recallEntry)
  c.set('place', place)
  return place
}

function inRoom(c: Ctx, id: string) {
  const rp: RelyingParty = {
    id: c.env.BASE_DOMAIN.toLowerCase(),
    origin: new URL(c.req.url).origin,
  }
  return {
    id,
    rp,
    stub: c.executionCtx.exports.Room.getByName(id),
  }
}

async function roomOf(c: Ctx) {
  const place = await placeOf(c)
  return place.kind === 'room'
    ? inRoom(c, place.id)
    : undefined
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

async function claimOf(c: Ctx): Promise<PassClaim | undefined> {
  const token = passOf(c)
  return token
    ? {
        hash: await hashToken(token),
        member: c.req.header('X-Member') ?? c.req.query('member'),
      }
    : undefined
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
  const claim = await claimOf(c)
  if (!token || !claim)
    return null
  const { session, renew } = await stub.session(claim)
  if (renew)
    setPass(c, token)
  return session
}

app.use('/api/*', async (c, next) => {
  await next()
  for (const [name, value] of Object.entries(ANSWER_HEADERS))
    c.header(name, value)
})

app.use('/api/*', async (c, next) => {
  const [network] = networksOf(c.req.header('CF-Connecting-IP'))
  if (network && !(await c.env.REQUESTS.limit({ key: network })).success)
    return failure(c, 'slow_down', 429)
  await next()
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

app.use('/api/room/*', async (c, next) => {
  const expected = c.req.header('X-Room')
  if (expected !== undefined) {
    const place = await placeOf(c)
    if (place.kind !== 'room' || place.id !== expected)
      return failure(c, 'moved', 409)
  }
  await next()
})

app.get('/api/site', async (c) => {
  const place = await findPlace(c, findEntry)
  if (place.kind !== 'room' && passOf(c))
    clearPass(c)
  if (place.kind === 'base') {
    const { creation, challenge, legal } = await readSettings(c.env.DB)
    return c.json<SiteResponse>({
      kind: 'base',
      location: suggestLocation(c.req.raw.cf as IncomingRequestCfProperties | undefined),
      creation: { code: creation === 'code', challenge: challenge?.site ?? null },
      legal,
    })
  }
  if (place.kind === 'moved') {
    return c.json<SiteResponse>({
      kind: 'moved',
      label: place.label,
    })
  }
  if (place.kind === 'none')
    return c.json<SiteResponse>({ kind: 'none' }, 404)
  const room = inRoom(c, place.id)
  const [session, { legal }] = await Promise.all([
    sessionOf(c, room.stub),
    readSettings(c.env.DB),
  ])
  return c.json<SiteResponse>({
    kind: 'room',
    roomId: room.id,
    session,
    legal,
  })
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

const REFUSED_STATUS = {
  code_required: 403,
  code_invalid: 403,
  challenge_failed: 403,
  address_limit: 429,
  day_limit: 429,
} as const

interface NewRoom {
  name: string
  location: RoomLocation
  setupHash: string
}

function createObject(c: Ctx, roomId: string, { name, location, setupHash }: NewRoom) {
  return c.executionCtx.exports.Room.getByName(roomId, { locationHint: location }).create({ roomId, name, setupHash })
}

async function createdBefore(c: Ctx, wanted: NewRoom): Promise<string | undefined> {
  const roomId = await findSetup(c.env.DB, wanted.setupHash)
  if (roomId)
    await createObject(c, roomId, wanted)
  return roomId
}

async function createRoom(c: Ctx, wanted: NewRoom): Promise<string | undefined> {
  const db = c.env.DB
  for (let attempt = 0; attempt < ROOM_ID_ATTEMPTS; attempt++) {
    const roomId = generateRoomId()
    if (!await addEntry(db, {
      id: roomId,
      location: wanted.location,
      setupHash: wanted.setupHash,
      now: Date.now(),
    })) {
      const before = await createdBefore(c, wanted)
      if (before)
        return before
      continue
    }
    try {
      const created = await createObject(c, roomId, wanted)
      if (created.ok)
        return roomId
    }
    catch (error) {
      logProblem('A room could not be created', error)
    }
    await removeEntry(db, roomId)
  }
  return undefined
}

app.post('/api/rooms', async (c) => {
  if (siteOf(c).kind !== 'base')
    return failure(c, 'not_found', 404)
  const body = await bodyOf(c)
  const name = normalizeRoomName(body?.name)
  const location = body?.location
  const setupToken = parseToken(body?.setupToken)
  if (!name || !isLocation(location) || !setupToken)
    return failure(c, 'bad_request', 400)
  const wanted = { name, location, setupHash: await hashToken(setupToken) }
  const before = await createdBefore(c, wanted)
  if (before)
    return c.json<CreateRoomResponse>({ roomId: before }, 201)

  const settings = await readSettings(c.env.DB)
  let admission: Admission
  try {
    admission = await admit(c.env, settings, {
      code: body?.code,
      challenge: body?.challenge,
      address: c.req.header('CF-Connecting-IP'),
      now: Date.now(),
    })
  }
  catch (error) {
    logProblem('It could not be decided who may create a room', error)
    return failure(c, 'unavailable', 503)
  }
  if (!admission.ok) {
    const meanwhile = await createdBefore(c, wanted)
    return meanwhile
      ? c.json<CreateRoomResponse>({ roomId: meanwhile }, 201)
      : failure(c, admission.error, REFUSED_STATUS[admission.error])
  }
  if (admission.limitReached) {
    const text = `${c.env.BASE_DOMAIN}: the limit of ${settings.roomsPerDay} new rooms a day has been reached. Until 00:00 UTC, rooms can be created only with a code.`
    console.warn(text)
    if (settings.alerts)
      c.executionCtx.waitUntil(alertOperator(settings.alerts, text))
  }
  const roomId = await createRoom(c, wanted)
  if (!roomId) {
    if (admission.code)
      await returnCode(c.env.DB, admission.code)
    return failure(c, 'unavailable', 503)
  }
  return c.json<CreateRoomResponse>({ roomId }, 201)
})

app.get('/api/rooms/:id', async (c) => {
  if (siteOf(c).kind !== 'base')
    return failure(c, 'not_found', 404)
  const id = c.req.param('id')
  if (!isValidRoomId(id))
    return failure(c, 'room_not_found', 404)
  const entry = await findEntry(c.env.DB, id)
  if (entry?.id === id)
    return c.json<RoomAddressResponse>({ label: entry.alias ?? entry.id })
  return await c.executionCtx.exports.Room.getByName(id).wake()
    ? failure(c, 'unavailable', 503)
    : failure(c, 'room_not_found', 404)
})

app.post('/api/operations', async (c) => {
  if (siteOf(c).kind !== 'base')
    return failure(c, 'not_found', 404)
  const running = runOperations({
    db: c.env.DB,
    rooms: c.executionCtx.exports.Room,
    domain: c.env.BASE_DOMAIN,
    now: Date.now(),
  })
  c.executionCtx.waitUntil(running)
  await running
  return c.json({})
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
  const name = parseSealed(body?.name, SEALED_NAME_PATTERN)
  if (!response || !wrappedKey || !name)
    return failure(c, 'bad_request', 400)
  const result = await room.stub.setupFinish({
    setupToken,
    rp: room.rp,
    response,
    wrappedKey,
    name,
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
    claim: await claimOf(c),
    rpId: room.rp.id,
  })
  if (!result.ok)
    return roomFailure(c, result)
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
    claim: await claimOf(c),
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

const ROOM_ERROR_STATUS: Partial<Record<ApiErrorCode, 401 | 403 | 404 | 409 | 429>> = {
  not_found: 404,
  room_not_found: 404,
  not_entered: 401,
  moved: 409,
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
  slow_down: 429,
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

function forMembers(method: 'get' | 'post', path: string, handle: (c: Ctx, room: ReturnType<typeof inRoom>, claim: PassClaim) => Promise<Response>): void {
  app.on(method, path, async (c) => {
    const room = await roomOf(c)
    if (!room)
      return failure(c, 'room_not_found', 404)
    const claim = await claimOf(c)
    return claim
      ? await handle(c, room, claim)
      : failure(c, 'not_entered', 401)
  })
}

forMembers('get', '/api/room/passkeys', async (c, room, claim) => {
  const result = await room.stub.passkeys(claim)
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<PasskeysResponse>(result.value)
})

forMembers('post', '/api/room/passkeys/options', async (c, room, claim) => {
  const result = await room.stub.addPasskeyOptions({
    claim,
    rpId: room.rp.id,
  })
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<AddPasskeyOptionsResponse>({ ...result.value, expiresIn: CHALLENGE_LIFETIME })
})

forMembers('post', '/api/room/passkeys/finish', async (c, room, claim) => {
  const body = await bodyOf(c)
  const response = parseRegistration(body?.credential)
  const wrappedKey = parseWrappedKey(body?.wrappedKey)
  if (!response || !wrappedKey)
    return failure(c, 'bad_request', 400)
  const result = await room.stub.addPasskeyFinish({
    claim,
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
  act: (stub: DurableObjectStub<Room>, claim: PassClaim, input: T) => Promise<Result<AdminState>>,
  status: 200 | 201 = 200,
): void {
  forMembers('post', path, async (c, room, claim) => {
    const body = await bodyOf(c)
    const input = body && parse(body)
    if (input === undefined)
      return failure(c, 'bad_request', 400)
    const result = await act(room.stub, claim, input)
    if (!result.ok)
      return roomFailure(c, result)
    return c.json<AdminState>(result.value, status)
  })
}

forMembers('get', '/api/room/admin', async (c, room, claim) => {
  const result = await room.stub.adminState(claim)
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<AdminState>(result.value)
})

adminAction(
  '/api/room/admin/name',
  body => normalizeRoomName(body.name),
  (stub, claim, name) => stub.renameRoom({ claim, name }),
)

adminAction(
  '/api/room/admin/passphrase',
  body => parseSealed(body.passphrase, SEALED_PASSPHRASE_PATTERN),
  (stub, claim, passphrase) => stub.setPassphrase({ claim, passphrase }),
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
  (stub, claim, input) => stub.invite({ claim, ...input }),
  201,
)

adminAction(
  '/api/room/admin/invites/revoke',
  body => parseUserId(body.userId),
  (stub, claim, userId) => stub.revokeInvite({ claim, userId }),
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
  (stub, claim, input) => stub.renameMember({ claim, ...input }),
)

adminAction(
  '/api/room/admin/members/suspend',
  body => parseUserId(body.userId),
  (stub, claim, userId) => stub.suspendMember({ claim, userId }),
)

adminAction(
  '/api/room/admin/members/clear',
  body => parseUserId(body.userId),
  (stub, claim, userId) => stub.clearProfile({ claim, userId }),
)

adminAction(
  '/api/room/admin/members/role',
  (body) => {
    const userId = parseUserId(body.userId)
    return userId && typeof body.admin === 'boolean'
      ? { userId, admin: body.admin }
      : undefined
  },
  (stub, claim, input) => stub.setRole({ claim, ...input }),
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
  (stub, claim, input) => stub.revokeMemberPass({ claim, ...input }),
)

adminAction(
  '/api/room/admin/joining',
  body => typeof body.paused === 'boolean'
    ? body.paused
    : undefined,
  (stub, claim, paused) => stub.setJoining({ claim, paused }),
)

forMembers('post', '/api/room/admin/delete', async (c, room, claim) => {
  const result = await room.stub.deleteRoom(claim)
  if (!result.ok)
    return roomFailure(c, result)
  forgetEntries()
  clearPass(c)
  return c.json({})
})

function closedSocket(reason: CloseReason): Response {
  const pair = new WebSocketPair()
  const server = pair[1]
  server.accept()
  server.send(JSON.stringify({ t: 'closed', reason } satisfies ServerFrame))
  server.close(CLOSE_CODES[reason], reason)
  return new Response(null, { status: 101, webSocket: pair[0] })
}

app.get('/api/room/socket', async (c) => {
  const url = new URL(c.req.url)
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket')
    return failure(c, 'bad_request', 400)
  if (c.req.header('Origin') !== url.origin)
    return failure(c, 'bad_origin', 403)
  const place = await placeOf(c)
  if (place.kind !== 'room' || (c.req.query('room') ?? place.id) !== place.id)
    return closedSocket('moved')
  const claim = await claimOf(c)
  if (!claim)
    return closedSocket('not_entered')
  const answer = await inRoom(c, place.id).stub.fetch(new Request(url, {
    headers: { 'Upgrade': 'websocket', 'X-Pass': claim.hash },
  }))
  if (answer.webSocket)
    return answer
  if (answer.status === 429)
    return failure(c, 'slow_down', 429)
  return closedSocket(answer.status === 409
    ? 'moved'
    : 'not_entered')
})

forMembers('get', '/api/room/passes', async (c, room, claim) => {
  const result = await room.stub.passes(claim)
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<PassesResponse>(result.value)
})

forMembers('post', '/api/room/passes/revoke', async (c, room, claim) => {
  const passId = parsePassId((await bodyOf(c))?.passId)
  if (!passId)
    return failure(c, 'bad_request', 400)
  const result = await room.stub.revokePass({
    claim,
    passId,
  })
  if (!result.ok)
    return roomFailure(c, result)
  if (result.value.ended)
    clearPass(c)
  return c.json<PassesResponse>({ passes: result.value.passes })
})

forMembers('post', '/api/room/messages/delete', async (c, room, claim) => {
  const ids = (await bodyOf(c))?.ids
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > DELETE_LIMIT || !ids.every(isMessageId) || new Set(ids).size !== ids.length)
    return failure(c, 'bad_request', 400)
  const result = await room.stub.deleteMessages({
    claim,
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
  const preview = parseSealed(form.get('preview'), SEALED_PREVIEW_PATTERN)
  const thumbnail = await parseSealedBytes(form.get('thumbnail'), SEALED_THUMBNAIL_MAX_SIZE)
  const image = await parseSealedBytes(form.get('image'), SEALED_IMAGE_MAX_SIZE)
  return isMessageId(id) && body && thumbnail && image
    ? {
        id,
        body,
        preview,
        thumbnail,
        image,
      }
    : undefined
}

forMembers('post', IMAGES_PATH, async (c, room, claim) => {
  const image = await imageOf(c)
  if (!image)
    return failure(c, 'bad_request', 400)
  const result = await room.stub.addImage({
    claim,
    ...image,
  })
  if (!result.ok)
    return roomFailure(c, result)
  return c.json({})
})

forMembers('get', IMAGES_PATH, async (c, room, claim) => {
  const query = c.req.query('before')
  const before = query === undefined
    ? undefined
    : Number(query)
  if (before !== undefined && !(Number.isSafeInteger(before) && before > 0))
    return failure(c, 'bad_request', 400)
  const result = await room.stub.images({
    claim,
    before,
  })
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<ImagesResponse>(result.value)
})

function imageRoute(path: string, part: ImagePart): void {
  forMembers('get', path, async (c, room, claim) => {
    const id = c.req.param('id')
    if (!isMessageId(id))
      return failure(c, 'bad_request', 400)
    const result = await room.stub.image({
      claim,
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

forMembers('get', '/api/room/profile', async (c, room, claim) => {
  const result = await room.stub.profile(claim)
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<ProfileResponse>(result.value)
})

forMembers('post', '/api/room/profile', async (c, room, claim) => {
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
    claim,
    profile,
  })
  if (!result.ok)
    return roomFailure(c, result)
  return c.json({})
})

forMembers('get', '/api/room/icons/:userId', async (c, room, claim) => {
  const userId = c.req.param('userId')
  if (!isUserId(userId))
    return failure(c, 'bad_request', 400)
  const result = await room.stub.icon({
    claim,
    userId,
  })
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<IconResponse>(result.value)
})

forMembers('get', '/api/room/push', async (c, room, claim) => {
  const result = await room.stub.pushKey(claim)
  if (!result.ok)
    return roomFailure(c, result)
  return c.json<PushKeyResponse>(result.value)
})

forMembers('post', '/api/room/push', async (c, room, claim) => {
  const body = await bodyOf(c)
  const subscription = body && await parsePush(body, c.env.PUSH_HOSTS.split(' '))
  if (!subscription)
    return failure(c, 'bad_request', 400)
  const result = await room.stub.savePush({
    claim,
    origin: room.rp.origin,
    subscription,
  })
  if (!result.ok)
    return roomFailure(c, result)
  return c.json({})
})

forMembers('post', '/api/room/push/remove', async (c, room, claim) => {
  const result = await room.stub.removePush(claim)
  if (!result.ok)
    return roomFailure(c, result)
  return c.json({})
})

forMembers('post', '/api/room/leave', async (c, room, claim) => {
  const result = await room.stub.leave(claim)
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

app.onError((error, c) => {
  logProblem(`${c.req.method} ${routePath(c)} failed`, error)
  return failure(c, 'unavailable', 503)
})

export default {
  fetch: app.fetch,
  async scheduled(controller, env, ctx) {
    await tidyCreation(env.DB, controller.scheduledTime)
    await tidyOperations(env.DB, controller.scheduledTime)
    await visitRooms(env.DB, ctx.exports.Room, controller.scheduledTime)
  },
} satisfies ExportedHandler<Env>
