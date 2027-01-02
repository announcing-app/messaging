import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import type { AdminMember, AdminState, CreationOptionsJSON, CredentialDescriptorJSON, IconResponse, MemberStatus, PassesResponse, PasskeysResponse, PassSummary, ProfileRequest, ProfileResponse, RequestOptionsJSON, RoomSession, WrappedKey } from '../../shared/api.ts'
import type { ChatMessage, ClientFrame, CloseReason, DeletionNotice, ServerFrame, SystemKind } from '../../shared/chat.ts'
import type { ImagesResponse, StorageUse } from '../../shared/images.ts'
import type { RoomOverview } from '../../shared/operator.ts'
import type { PushKeyResponse, SavePushRequest } from '../../shared/push.ts'
import type { VapidKeys } from '../push/vapid.ts'
import type { RelyingParty } from '../webauthn.ts'
import type { Challenge } from './challenge.ts'
import type { ImagePart, SealedImage } from './images.ts'
import type { WaitingPush } from './push.ts'
import { DurableObject } from 'cloudflare:workers'
import { INVITE_FAILURE_LIMIT, MEMBER_LIMIT, PASSKEY_LIMIT } from '../../shared/api.ts'
import { randomToken } from '../../shared/base64url.ts'
import { BUILD } from '../../shared/build.ts'
import { CLOSE_CODES, isContent, isMessageId, SEALED_MESSAGE_PATTERN, SEALED_REACTION_PATTERN, SOCKET_FRAME_MAX_LENGTH, SOCKET_PING, SOCKET_PONG, SOCKETS_PER_MEMBER } from '../../shared/chat.ts'
import { decodeUserHandle, encodeUserHandle, newUserId } from '../../shared/handle.ts'
import { SEALED_PREVIEW_PATTERN } from '../../shared/push.ts'
import { deliver } from '../push/deliver.ts'
import { newVapidKeys, vapidHeader } from '../push/vapid.ts'
import { hashToken } from '../tokens.ts'
import { verifyAuthentication, verifyRegistration } from '../webauthn.ts'
import { issueChallenge, newChallengeKey, readChallenge } from './challenge.ts'
import { changedSince, chatMembers, currentRev, deleteMessage, findMessage, insertMessage, insertSystemMessage, markRead, pageBefore, readSeqOf, setReaction, storedBody, unreadCount } from './chat.ts'
import { imagesBefore, insertImage, readImage } from './images.ts'
import { lastWritten, nextStep, plannedDeletion } from './lifetime.ts'
import {
  clearPreviews,
  composePush,
  forgetAttempts,
  keepVapidKeys,
  nextRetry,
  PUSH_BATCH,
  pushAudience,
  readPushToken,
  readVapidKeys,
  releaseRetries,
  removeSubscription,
  savePreview,
  savePushToken,
  saveSubscription,
  settlePush,
  waitingPushes,
} from './push.ts'
import { migrate, schemaVersion } from './schema.ts'
import { expandCapacity, fitsImage, fitsText, fixCapacity, storageUse } from './storage.ts'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export const RP_NAME = 'Messaging'
export const SETUP_LIFETIME = DAY
export const CHALLENGE_LIFETIME = 10 * MINUTE
export const PASS_LIMIT = 10
export const PASS_IDLE_LIFETIME = 400 * DAY
export const PASS_TOUCH_INTERVAL = HOUR
export const RECENT_AUTH_LIFETIME = 10 * MINUTE
export const INVITE_LIFETIME = 30 * DAY
export const READ_GRACE = 2000
export const ERASE_RETRY = HOUR

const PUSH_CONCURRENCY = 6
const PUSH_FAILURE_DELAY = 10 * MINUTE

export type RoomError =
  | 'room_exists'
  | 'not_found'
  | 'room_not_found'
  | 'setup_unavailable'
  | 'challenge_expired'
  | 'verification_failed'
  | 'unknown_credential'
  | 'not_entered'
  | 'auth_required'
  | 'passkey_limit'
  | 'forbidden'
  | 'passphrase_required'
  | 'member_limit'
  | 'invite_unavailable'
  | 'wrong_passphrase'
  | 'joining_paused'
  | 'last_admin'
  | 'duplicate'
  | 'storage_full'
  | 'push_expired'
  | 'bad_request'

export type Result<T> =
  | { ok: true, value: T }
  | { ok: false, error: RoomError, remaining?: number }

export interface SessionState {
  session: RoomSession | null
  renew: boolean
}

export interface Entered {
  session: RoomSession
  passToken: string
}

interface RoomRow extends Record<string, SqlStorageValue> {
  id: string
  name: string
  challenge_key: ArrayBuffer
  setup_user_id: string | null
}

interface PasskeyRow extends Record<string, SqlStorageValue> {
  id: string
  user_id: string
  public_key: ArrayBuffer
  counter: number
  transports: string
  wrapped_key: string
  key_version: number
}

interface PassRow extends Record<string, SqlStorageValue> {
  id: number
  user_id: string
  admin: number
  created_at: number
  last_used_at: number
}

interface SocketState {
  userId: string
  passId: number
}

interface Notice {
  kind: SystemKind
  target: string | null
}

interface InviteRow extends Record<string, SqlStorageValue> {
  user_id: string
  verifier_hash: string
  wrapped_key: string
  key_version: number
  failures: number
}

type RegistrationInfo = Awaited<ReturnType<typeof verifyRegistration>>

const ROOM_COLUMNS = 'id, name, challenge_key, setup_user_id'

function ok<T>(value: T): Result<T> {
  return { ok: true, value }
}

function fail(error: RoomError): Result<never> {
  return { ok: false, error }
}

function creationOptions(input: {
  room: RoomRow
  userId: string
  rpId: string
  challenge: string
  excludeCredentials: CredentialDescriptorJSON[]
}): CreationOptionsJSON {
  return {
    rp: { id: input.rpId, name: RP_NAME },
    user: {
      id: encodeUserHandle({ roomId: input.room.id, userId: input.userId }),
      name: input.room.name,
      displayName: input.room.name,
    },
    challenge: input.challenge,
    pubKeyCredParams: [
      { type: 'public-key', alg: -7 },
      { type: 'public-key', alg: -257 },
    ],
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    excludeCredentials: input.excludeCredentials,
  }
}

export class Room extends DurableObject<Env> {
  readonly #sql: SqlStorage
  #created: boolean
  #alarmAt: number | undefined

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.#sql = ctx.storage.sql
    this.#created = schemaVersion(ctx.storage) > 0
    if (this.#created)
      migrate(ctx.storage)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(SOCKET_PING, SOCKET_PONG))
    void ctx.blockConcurrencyWhile(async () => {
      this.#alarmAt = await ctx.storage.getAlarm() ?? undefined
      if (this.#alarmAt === undefined)
        this.#wakeForLife()
    })
  }

  schemaVersion(): number {
    return schemaVersion(this.ctx.storage)
  }

  override async fetch(request: Request): Promise<Response> {
    const token = request.headers.get('X-Pass')
    const hash = token
      ? await hashToken(token)
      : undefined
    const pass = hash
      ? this.#pass(hash, Date.now())
      : undefined
    const pair = new WebSocketPair()
    const [client, server] = [pair[0], pair[1]]
    if (!pass) {
      server.accept()
      this.#end(server, 'not_entered')
      return new Response(null, { status: 101, webSocket: client })
    }

    const open = this.ctx.getWebSockets(pass.user_id).filter(socket => socket.readyState === WebSocket.READY_STATE_OPEN)
    for (const socket of open.slice(0, Math.max(0, open.length - SOCKETS_PER_MEMBER + 1)))
      this.#end(socket, 'replaced')
    this.ctx.acceptWebSocket(server, [pass.user_id])
    const state: SocketState = { userId: pass.user_id, passId: pass.id }
    server.serializeAttachment(state)
    server.send(JSON.stringify(this.#hello(pass.user_id, Number(new URL(request.url).searchParams.get('rev')))))
    return new Response(null, { status: 101, webSocket: client })
  }

  override webSocketMessage(socket: WebSocket, data: string | ArrayBuffer): void {
    const state = socket.deserializeAttachment() as SocketState | null
    if (!state || !this.#passIsValid(state.passId)) {
      this.#end(socket, 'not_entered')
      return
    }
    if (typeof data !== 'string' || data.length > SOCKET_FRAME_MAX_LENGTH) {
      socket.close(1009, 'too_large')
      return
    }
    let frame: Partial<ClientFrame>
    try {
      const parsed: unknown = JSON.parse(data)
      if (typeof parsed !== 'object' || parsed === null)
        return
      frame = parsed
    }
    catch {
      return
    }
    if (frame.t === 'send') {
      this.#receive(socket, state, frame)
    }
    else if (frame.t === 'history' && Number.isSafeInteger(frame.before)) {
      this.#send(socket, {
        t: 'history',
        before: frame.before!,
        ...pageBefore(this.#sql, frame.before),
      })
    }
    else if (frame.t === 'read' && Number.isSafeInteger(frame.seq)) {
      this.#read(socket, state, frame.seq!)
    }
    else if (frame.t === 'react' && isMessageId(frame.id) && (frame.body === null || (typeof frame.body === 'string' && SEALED_REACTION_PATTERN.test(frame.body)))) {
      if (frame.body !== null && !fitsText(this.#sql, frame.body.length, Date.now())) {
        this.#send(socket, { t: 'rejected', id: frame.id, reason: 'storage_full' })
        return
      }
      const message = setReaction(this.#sql, frame.id, state.userId, frame.body)
      if (message)
        this.#broadcast({ t: 'message', message })
    }
  }

  override webSocketClose(socket: WebSocket, code: number): void {
    try {
      socket.close(code === 1005 || code === 1006
        ? 1000
        : code)
    }
    catch {}
  }

  override async alarm(): Promise<void> {
    this.#alarmAt = undefined
    const step = this.#created
      ? nextStep(this.#sql)
      : undefined
    if (step && step.at <= Date.now()) {
      if (step.act === 'delete')
        return await this.#erase()
      this.#warn(step.notice)
    }
    try {
      const at = await this.#sendPushes()
      if (at !== undefined)
        this.#wake(at)
    }
    catch (error) {
      console.error(error)
      this.#wake(Date.now() + PUSH_FAILURE_DELAY)
    }
    this.#wakeForLife()
  }

  #wakeForLife(): void {
    const step = this.#created
      ? nextStep(this.#sql)
      : undefined
    if (step)
      this.#wake(step.at)
  }

  #warn(notice: DeletionNotice): void {
    const message = insertSystemMessage(this.#sql, {
      id: randomToken(16),
      kind: notice,
      target: null,
      now: Date.now(),
    })
    this.#broadcast({ t: 'message', message })
  }

  async #erase(): Promise<void> {
    const room = this.#created
      ? this.#sql.exec<{ id: string }>('SELECT id FROM room').toArray()[0]
      : undefined
    if (!room)
      return
    const now = Date.now()
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec('UPDATE room SET closed_at = COALESCE(closed_at, ?)', now)
      this.#sql.exec('DELETE FROM invites')
      this.#sql.exec('DELETE FROM passes')
    })
    this.#endAll('deleted')
    this.#wake(now + ERASE_RETRY)
    try {
      await this.env.DB.prepare('DELETE FROM rooms WHERE id = ?').bind(room.id).run()
      await this.ctx.storage.deleteAll()
    }
    catch (error) {
      console.error('A room could not be erased yet', error)
      return
    }
    this.#created = false
    this.#alarmAt = undefined
  }

  #wake(at: number): void {
    if (this.#alarmAt !== undefined && this.#alarmAt <= at)
      return
    this.#alarmAt = at
    void this.ctx.storage.setAlarm(at)
  }

  #connected(userId: string): boolean {
    return this.ctx.getWebSockets(userId).length > 0
  }

  #announce(message: ChatMessage, preview?: string): void {
    const audience = pushAudience(this.#sql, message.sender!)
    if (audience.length === 0)
      return
    if (preview)
      savePreview(this.#sql, message.seq, preview)
    this.#wake(audience.every(userId => this.#connected(userId))
      ? message.sentAt + READ_GRACE
      : message.sentAt)
  }

  #waitingPushes(): WaitingPush[] {
    return waitingPushes(this.#sql, Date.now() - PASS_IDLE_LIFETIME)
  }

  #pushableAt(push: WaitingPush): number {
    return this.#connected(push.userId)
      ? push.since + READ_GRACE
      : push.since
  }

  async #sendPushes(): Promise<number | undefined> {
    const keys = this.#created
      ? readVapidKeys(this.#sql)
      : undefined
    if (!keys)
      return undefined
    const now = Date.now()
    releaseRetries(this.#sql, now)
    const ready = this.#waitingPushes().filter(push => this.#pushableAt(push) <= now).slice(0, PUSH_BATCH)
    const queues = Map.groupBy(ready, push => new URL(push.endpoint).origin)
    const senders = Math.max(1, Math.floor(PUSH_CONCURRENCY / queues.size))
    await Promise.all([...queues].map(async ([audience, queue]) => {
      const token = await this.#pushToken(keys, audience, now)
      await Promise.all(Array.from({ length: senders }, async () => {
        for (let push = queue.shift(); push; push = queue.shift())
          await this.#sendPush(token, push)
      }))
    }))
    if (!this.#created)
      return undefined
    const waiting = this.#waitingPushes()
    forgetAttempts(this.#sql, waiting)
    const next = waiting.map(push => this.#pushableAt(push))
    const retry = nextRetry(this.#sql)
    if (retry !== undefined)
      next.push(retry)
    if (next.length > 0)
      return Math.min(...next)
    clearPreviews(this.#sql)
    return undefined
  }

  async #pushToken(keys: VapidKeys, audience: string, now: number): Promise<string> {
    const stored = readPushToken(this.#sql, audience, now)
    if (stored)
      return stored
    const header = await vapidHeader(keys, `https://${this.env.BASE_DOMAIN}`, audience, now)
    if (this.#created)
      savePushToken(this.#sql, audience, header, now)
    return header
  }

  async #sendPush(authorization: string, push: WaitingPush): Promise<void> {
    const composed = this.#created
      ? composePush(this.#sql, push)
      : undefined
    if (!composed)
      return
    const outcome = await deliver(authorization, composed.target, composed.message, Date.now())
    if (this.#created)
      settlePush(this.#sql, push, outcome, Date.now())
  }

  #hello(userId: string, since: number): ServerFrame {
    const changed = Number.isSafeInteger(since) && since > 0
      ? changedSince(this.#sql, since)
      : undefined
    return {
      t: 'hello',
      build: BUILD,
      userId,
      roomName: this.#sql.exec<{ name: string }>('SELECT name FROM room').one().name,
      rev: currentRev(this.#sql),
      reset: !changed,
      ...(changed
        ? { messages: changed, more: false }
        : pageBefore(this.#sql, undefined)),
      readSeq: readSeqOf(this.#sql, userId),
      unread: unreadCount(this.#sql, userId),
      members: chatMembers(this.#sql),
    }
  }

  #receive(socket: WebSocket, state: SocketState, frame: Partial<Extract<ClientFrame, { t: 'send' }>>): void {
    const { id, body, preview } = frame
    if (!isMessageId(id))
      return
    if (typeof body !== 'string' || !SEALED_MESSAGE_PATTERN.test(body)) {
      this.#send(socket, { t: 'rejected', id, reason: 'invalid' })
      return
    }
    const existing = findMessage(this.#sql, id)
    if (existing) {
      this.#send(socket, existing.sender === state.userId && storedBody(this.#sql, id) === body
        ? { t: 'message', message: existing }
        : { t: 'rejected', id, reason: 'duplicate' })
      return
    }
    const now = Date.now()
    if (!fitsText(this.#sql, body.length, now)) {
      this.#send(socket, { t: 'rejected', id, reason: 'storage_full' })
      return
    }
    const message = insertMessage(this.#sql, {
      id,
      sender: state.userId,
      kind: 'text',
      body,
      now,
    })
    this.#broadcast({ t: 'message', message })
    this.#announce(message, typeof preview === 'string' && SEALED_PREVIEW_PATTERN.test(preview)
      ? preview
      : undefined)
  }

  #read(socket: WebSocket, state: SocketState, seq: number): void {
    const frame: ServerFrame = {
      t: 'read',
      seq: markRead(this.#sql, state.userId, seq),
    }
    for (const other of this.ctx.getWebSockets(state.userId)) {
      if (other !== socket)
        this.#send(other, frame)
    }
  }

  #send(socket: WebSocket, frame: ServerFrame): void {
    try {
      socket.send(JSON.stringify(frame))
    }
    catch {}
  }

  #end(socket: WebSocket, reason: CloseReason): void {
    this.#send(socket, { t: 'closed', reason })
    try {
      socket.close(CLOSE_CODES[reason], reason)
    }
    catch {}
  }

  #endAll(reason: CloseReason): void {
    for (const socket of this.ctx.getWebSockets())
      this.#end(socket, reason)
  }

  #broadcast(frame: ServerFrame): void {
    const text = JSON.stringify(frame)
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(text)
      }
      catch {}
    }
  }

  #passIsValid(passId: number): boolean {
    return this.#created && this.#sql.exec(
      `SELECT 1 FROM passes JOIN users ON users.id = passes.user_id WHERE passes.id = ? AND users.status = 'active'`,
      passId,
    ).toArray().length > 0
  }

  #membershipChanged(): void {
    const valid = new Set(this.#sql.exec<{ id: number }>(
      `SELECT passes.id FROM passes JOIN users ON users.id = passes.user_id WHERE users.status = 'active'`,
    ).toArray().map(row => row.id))
    for (const socket of this.ctx.getWebSockets()) {
      const state = socket.deserializeAttachment() as SocketState | null
      if (!state || !valid.has(state.passId))
        this.#end(socket, 'not_entered')
    }
    this.#broadcast({
      t: 'members',
      members: chatMembers(this.#sql),
    })
  }

  #settled<T>(result: Result<T>, notice?: (value: T) => Notice | undefined): Result<T> {
    if (!result.ok)
      return result
    const note = notice?.(result.value)
    const message = note && insertSystemMessage(this.#sql, {
      id: randomToken(16),
      kind: note.kind,
      target: note.target,
      now: Date.now(),
    })
    this.#membershipChanged()
    if (message)
      this.#broadcast({ t: 'message', message })
    return result
  }

  async create(input: { roomId: string, name: string }): Promise<Result<{ setupToken: string }>> {
    const setupToken = randomToken()
    const hash = await hashToken(setupToken)
    const now = Date.now()
    if (this.#created)
      return fail('room_exists')
    migrate(this.ctx.storage)
    this.#sql.exec(
      `INSERT INTO room (singleton, id, name, created_at, challenge_key, setup_token_hash, setup_user_id, setup_expires_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?)`,
      input.roomId,
      input.name,
      now,
      newChallengeKey(),
      hash,
      newUserId(),
      now + SETUP_LIFETIME,
    )
    this.#created = true
    this.#wakeForLife()
    return ok({ setupToken })
  }

  async session(passToken: string | undefined): Promise<SessionState> {
    if (!passToken)
      return { session: null, renew: false }
    const hash = await hashToken(passToken)
    const now = Date.now()
    const room = this.#room()
    const pass = this.#pass(hash, now)
    if (!room || !pass)
      return { session: null, renew: false }
    const renew = now - pass.last_used_at >= PASS_TOUCH_INTERVAL
    if (renew)
      this.#sql.exec('UPDATE passes SET last_used_at = ? WHERE id = ?', now, pass.id)
    return {
      session: this.#sessionOf(room, pass.user_id, pass.admin === 1),
      renew,
    }
  }

  async setupOptions(input: { setupToken: string, rpId: string }): Promise<Result<{ options: CreationOptionsJSON, userId: string, roomName: string }>> {
    const hash = await hashToken(input.setupToken)
    const now = Date.now()
    const room = this.#roomInSetup(hash, now)
    if (!room)
      return fail('setup_unavailable')
    const userId = room.setup_user_id!
    return ok({
      userId,
      roomName: room.name,
      options: creationOptions({
        room,
        userId,
        rpId: input.rpId,
        challenge: await issueChallenge(room.challenge_key, 'setup', now + CHALLENGE_LIFETIME),
        excludeCredentials: [],
      }),
    })
  }

  async setupFinish(input: {
    setupToken: string
    rp: RelyingParty
    response: RegistrationResponseJSON
    wrappedKey: WrappedKey
    name: string
    device: string
  }): Promise<Result<Entered>> {
    const hash = await hashToken(input.setupToken)
    const pending = this.#roomInSetup(hash, Date.now())
    if (!pending)
      return fail('setup_unavailable')
    const challenge = await readChallenge(pending.challenge_key, input.response.response.clientDataJSON, 'setup', Date.now())
    if (!challenge)
      return fail('challenge_expired')

    let info: RegistrationInfo
    try {
      info = await verifyRegistration(input.rp, challenge.text, input.response)
    }
    catch {
      return fail('verification_failed')
    }
    const passToken = randomToken()
    const passHash = await hashToken(passToken)

    return this.ctx.storage.transactionSync(() => {
      const now = Date.now()
      const room = this.#roomInSetup(hash, now)
      if (!room)
        return fail('setup_unavailable')
      if (!this.#useChallenge(challenge, now))
        return fail('challenge_expired')
      const userId = room.setup_user_id!
      this.#sql.exec('INSERT INTO users (id, name, admin, created_at) VALUES (?, ?, 1, ?)', userId, input.name, now)
      if (!this.#insertPasskey(userId, info, input.wrappedKey, now))
        throw new Error('The first passkey of a room could not be stored')
      this.#sql.exec('UPDATE room SET setup_token_hash = NULL, setup_user_id = NULL, setup_expires_at = NULL')
      this.#issuePass(passHash, userId, input.device, now)
      return ok({
        session: this.#sessionOf(room, userId, true),
        passToken,
      })
    })
  }

  async authOptions(input: { passToken: string | undefined, rpId: string }): Promise<Result<RequestOptionsJSON>> {
    const hash = input.passToken
      ? await hashToken(input.passToken)
      : undefined
    const now = Date.now()
    const room = this.#room()
    if (!room)
      return fail('room_not_found')
    const pass = hash
      ? this.#pass(hash, now)
      : undefined
    const allowCredentials = pass
      ? this.#descriptors(pass.user_id)
      : []
    return ok({
      rpId: input.rpId,
      challenge: await issueChallenge(room.challenge_key, 'auth', now + CHALLENGE_LIFETIME),
      userVerification: 'required',
      allowCredentials,
    })
  }

  async authFinish(input: {
    rp: RelyingParty
    response: AuthenticationResponseJSON
    passToken: string | undefined
    device: string
  }): Promise<Result<Entered & { wrappedKey: WrappedKey }>> {
    const replacedHash = input.passToken
      ? await hashToken(input.passToken)
      : undefined
    const room = this.#room()
    if (!room)
      return fail('room_not_found')
    const challenge = await readChallenge(room.challenge_key, input.response.response.clientDataJSON, 'auth', Date.now())
    if (!challenge)
      return fail('challenge_expired')
    const handle = input.response.response.userHandle
    if (handle !== undefined && decodeUserHandle(handle)?.roomId !== room.id)
      return fail('verification_failed')
    const known = this.#passkey(input.response.id)
    if (!known)
      return fail('unknown_credential')

    if (handle !== undefined && handle !== encodeUserHandle({ roomId: room.id, userId: known.user_id }))
      return fail('verification_failed')

    let info: Awaited<ReturnType<typeof verifyAuthentication>>
    try {
      info = await verifyAuthentication(input.rp, challenge.text, {
        id: known.id,
        publicKey: new Uint8Array(known.public_key),
        counter: known.counter,
        transports: JSON.parse(known.transports) as string[],
      }, input.response)
    }
    catch {
      return fail('verification_failed')
    }
    const passToken = randomToken()
    const passHash = await hashToken(passToken)

    return this.#settled(this.ctx.storage.transactionSync(() => {
      const now = Date.now()
      const passkey = this.#passkey(known.id)
      const user = passkey && this.#sql.exec<{ admin: number }>(`SELECT admin FROM users WHERE id = ? AND status = 'active'`, passkey.user_id).toArray()[0]
      if (!passkey || !user)
        return fail('unknown_credential')
      if (!this.#useChallenge(challenge, now))
        return fail('challenge_expired')
      this.#sql.exec(
        'UPDATE passkeys SET counter = ?, backed_up = ?, last_used_at = ? WHERE id = ?',
        info.newCounter,
        info.credentialBackedUp
          ? 1
          : 0,
        now,
        passkey.id,
      )
      const renewed = replacedHash !== undefined && this.#sql.exec(
        'UPDATE passes SET token_hash = ?, device = ?, created_at = ?, last_used_at = ? WHERE token_hash = ? AND user_id = ? RETURNING id',
        passHash,
        input.device,
        now,
        now,
        replacedHash,
        passkey.user_id,
      ).toArray().length > 0
      if (!renewed) {
        if (replacedHash)
          this.#sql.exec('DELETE FROM passes WHERE token_hash = ?', replacedHash)
        this.#issuePass(passHash, passkey.user_id, input.device, now)
      }
      return ok({
        session: this.#sessionOf(room, passkey.user_id, user.admin === 1),
        passToken,
        wrappedKey: { keyVersion: passkey.key_version, data: passkey.wrapped_key },
      })
    }))
  }

  async passkeys(passToken: string | undefined): Promise<Result<PasskeysResponse>> {
    const hash = passToken
      ? await hashToken(passToken)
      : undefined
    const pass = hash
      ? this.#pass(hash, Date.now())
      : undefined
    if (!pass)
      return fail('not_entered')
    return ok(this.#passkeySummary(pass.user_id))
  }

  async addPasskeyOptions(input: { passToken: string | undefined, rpId: string }): Promise<Result<{ options: CreationOptionsJSON, userId: string }>> {
    const hash = input.passToken
      ? await hashToken(input.passToken)
      : undefined
    const now = Date.now()
    const room = this.#room()
    const member = this.#recentlyAuthenticated(hash, now)
    if (!room || !member.ok) {
      return fail(member.ok
        ? 'not_entered'
        : member.error)
    }
    const userId = member.value.user_id
    const excludeCredentials = this.#descriptors(userId)
    if (excludeCredentials.length >= PASSKEY_LIMIT)
      return fail('passkey_limit')
    return ok({
      userId,
      options: creationOptions({
        room,
        userId,
        rpId: input.rpId,
        challenge: await issueChallenge(room.challenge_key, 'add', now + CHALLENGE_LIFETIME),
        excludeCredentials,
      }),
    })
  }

  async addPasskeyFinish(input: {
    passToken: string | undefined
    rp: RelyingParty
    response: RegistrationResponseJSON
    wrappedKey: WrappedKey
  }): Promise<Result<PasskeysResponse>> {
    const hash = input.passToken
      ? await hashToken(input.passToken)
      : undefined
    const room = this.#room()
    const early = this.#recentlyAuthenticated(hash, Date.now())
    if (!room || !early.ok) {
      return fail(early.ok
        ? 'not_entered'
        : early.error)
    }
    const challenge = await readChallenge(room.challenge_key, input.response.response.clientDataJSON, 'add', Date.now())
    if (!challenge)
      return fail('challenge_expired')

    let info: RegistrationInfo
    try {
      info = await verifyRegistration(input.rp, challenge.text, input.response)
    }
    catch {
      return fail('verification_failed')
    }

    return this.ctx.storage.transactionSync(() => {
      const now = Date.now()
      const member = this.#recentlyAuthenticated(hash, now)
      if (!member.ok)
        return member
      const userId = member.value.user_id
      if (this.#passkeySummary(userId).count >= PASSKEY_LIMIT)
        return fail('passkey_limit')
      if (!this.#useChallenge(challenge, now))
        return fail('challenge_expired')
      if (!this.#insertPasskey(userId, info, input.wrappedKey, now))
        return fail('verification_failed')
      return ok(this.#passkeySummary(userId))
    })
  }

  async adminState(passToken: string | undefined): Promise<Result<AdminState>> {
    const hash = passToken
      ? await hashToken(passToken)
      : undefined
    return this.#adminTransaction(hash, () => {})
  }

  async renameRoom(input: { passToken: string | undefined, name: string }): Promise<Result<AdminState>> {
    let renamedBy: string | undefined
    const result = await this.#asAdmin(input.passToken, (admin) => {
      const changed = this.#sql.exec('UPDATE room SET name = ?1 WHERE name <> ?1 RETURNING id', input.name).toArray()
      if (changed.length > 0)
        renamedBy = admin.user_id
    }, () => renamedBy === undefined
      ? undefined
      : { kind: 'renamed', target: renamedBy })
    if (renamedBy !== undefined)
      this.#broadcast({ t: 'room', name: input.name })
    return result
  }

  async setPassphrase(input: { passToken: string | undefined, passphrase: string }): Promise<Result<AdminState>> {
    return await this.#asAdmin(input.passToken, () => {
      this.#sql.exec('UPDATE room SET passphrase = ?', input.passphrase)
      this.#sql.exec('DELETE FROM invites')
    })
  }

  async invite(input: {
    passToken: string | undefined
    userId: string
    name: string | undefined
    inviteId: string
    verifier: string
    wrappedKey: WrappedKey
  }): Promise<Result<AdminState>> {
    const verifierHash = await hashToken(input.verifier)
    return await this.#asAdmin(input.passToken, (admin, now) => {
      if (this.#sql.exec<{ passphrase: string | null }>('SELECT passphrase FROM room').one().passphrase === null)
        return 'passphrase_required'
      if (input.userId === admin.user_id)
        return 'forbidden'
      if (this.#sql.exec('SELECT 1 FROM invites WHERE id = ? AND user_id <> ?', input.inviteId, input.userId).toArray().length > 0)
        return 'bad_request'

      const target = this.#member(input.userId)
      const counted = this.#sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM users WHERE status <> 'suspended'`).one().n
      if ((!target || target.status === 'suspended') && counted >= MEMBER_LIMIT)
        return 'member_limit'
      if (!target) {
        if (input.name === undefined)
          return 'bad_request'
        this.#sql.exec(
          `INSERT INTO users (id, admin, created_at, status, name, position)
           VALUES (?, 0, ?, 'invited', ?, (SELECT MAX(position) + 1 FROM users))`,
          input.userId,
          now,
          input.name,
        )
      }
      else {
        this.#sql.exec('DELETE FROM passkeys WHERE user_id = ?', input.userId)
        this.#sql.exec('DELETE FROM passes WHERE user_id = ?', input.userId)
        this.#sql.exec(`UPDATE users SET status = 'invited' WHERE id = ?`, input.userId)
      }
      this.#sql.exec(
        `INSERT INTO invites (user_id, id, verifier_hash, wrapped_key, key_version, failures, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET
           id = excluded.id,
           verifier_hash = excluded.verifier_hash,
           wrapped_key = excluded.wrapped_key,
           key_version = excluded.key_version,
           failures = 0,
           created_at = excluded.created_at,
           expires_at = excluded.expires_at`,
        input.userId,
        input.inviteId,
        verifierHash,
        input.wrappedKey.data,
        input.wrappedKey.keyVersion,
        now,
        now + INVITE_LIFETIME,
      )
    })
  }

  async renameMember(input: { passToken: string | undefined, userId: string, name: string }): Promise<Result<AdminState>> {
    return await this.#asAdmin(input.passToken, () => {
      if (!this.#member(input.userId))
        return 'bad_request'
      this.#sql.exec('UPDATE users SET name = ? WHERE id = ?', input.name, input.userId)
    })
  }

  async suspendMember(input: { passToken: string | undefined, userId: string }): Promise<Result<AdminState>> {
    return await this.#asAdmin(input.passToken, (admin) => {
      const target = this.#member(input.userId)
      if (!target || target.status === 'suspended')
        return 'bad_request'
      if (input.userId === admin.user_id)
        return 'forbidden'
      this.#suspend(input.userId)
    }, () => ({ kind: 'suspended', target: input.userId }))
  }

  async setRole(input: { passToken: string | undefined, userId: string, admin: boolean }): Promise<Result<AdminState>> {
    let changed = false
    return await this.#asAdmin(input.passToken, () => {
      const target = this.#member(input.userId)
      if (!target || (input.admin && target.status !== 'active'))
        return 'bad_request'
      if (!input.admin && target.admin === 1 && target.status === 'active' && this.#activeAdmins() <= 1)
        return 'last_admin'
      changed = target.status === 'active' && (target.admin === 1) !== input.admin
      this.#sql.exec('UPDATE users SET admin = ? WHERE id = ?', input.admin
        ? 1
        : 0, input.userId)
    }, () => changed
      ? {
          kind: input.admin
            ? 'admin_added'
            : 'admin_removed',
          target: input.userId,
        }
      : undefined)
  }

  async revokeInvite(input: { passToken: string | undefined, userId: string }): Promise<Result<AdminState>> {
    return await this.#asAdmin(input.passToken, () => {
      if (!this.#member(input.userId))
        return 'bad_request'
      this.#sql.exec('DELETE FROM invites WHERE user_id = ?', input.userId)
    })
  }

  async revokeMemberPass(input: { passToken: string | undefined, userId: string, passId: number }): Promise<Result<AdminState>> {
    return await this.#asAdmin(input.passToken, () => {
      if (!this.#member(input.userId))
        return 'bad_request'
      this.#sql.exec('DELETE FROM passes WHERE id = ? AND user_id = ?', input.passId, input.userId)
    })
  }

  async setJoining(input: { passToken: string | undefined, paused: boolean }): Promise<Result<AdminState>> {
    return await this.#asAdmin(input.passToken, () => {
      this.#sql.exec('UPDATE room SET joining_paused = ?', input.paused
        ? 1
        : 0)
    })
  }

  async passes(passToken: string | undefined): Promise<Result<PassesResponse>> {
    const hash = passToken
      ? await hashToken(passToken)
      : undefined
    const pass = hash
      ? this.#pass(hash, Date.now())
      : undefined
    if (!pass)
      return fail('not_entered')
    return ok({
      passes: this.#passesOf(pass.user_id, pass.id),
    })
  }

  async revokePass(input: { passToken: string | undefined, passId: number }): Promise<Result<PassesResponse & { ended: boolean }>> {
    const hash = input.passToken
      ? await hashToken(input.passToken)
      : undefined
    return this.#settled(this.ctx.storage.transactionSync(() => {
      const pass = hash
        ? this.#pass(hash, Date.now())
        : undefined
      if (!pass)
        return fail('not_entered')
      this.#sql.exec('DELETE FROM passes WHERE id = ? AND user_id = ?', input.passId, pass.user_id)
      return ok({
        passes: this.#passesOf(pass.user_id, pass.id),
        ended: input.passId === pass.id,
      })
    }))
  }

  async deleteMessages(input: { passToken: string | undefined, ids: string[] }): Promise<Result<null>> {
    const hash = input.passToken
      ? await hashToken(input.passToken)
      : undefined
    const result = this.ctx.storage.transactionSync((): Result<ChatMessage[]> => {
      const now = Date.now()
      const pass = hash
        ? this.#pass(hash, now)
        : undefined
      if (!pass)
        return fail('not_entered')
      const found = input.ids.map(id => findMessage(this.#sql, id)).filter(message => message !== undefined)
      if (found.length !== input.ids.length || !found.every(message => isContent(message.kind)))
        return fail('bad_request')
      const present = found.filter(message => !message.deleted)
      if (present.some(message => message.sender !== pass.user_id)) {
        const admin = this.#admin(hash, now)
        if (!admin.ok)
          return admin
      }
      return ok(present.map(message => deleteMessage(this.#sql, message.id, message.sender === pass.user_id
        ? 'sender'
        : 'admin', now)))
    })
    if (!result.ok)
      return result
    for (const message of result.value)
      this.#broadcast({ t: 'message', message })
    return ok(null)
  }

  async addImage(input: SealedImage & { passToken: string | undefined }): Promise<Result<null>> {
    const hash = input.passToken
      ? await hashToken(input.passToken)
      : undefined
    const result = this.ctx.storage.transactionSync((): Result<ChatMessage | null> => {
      const now = Date.now()
      const pass = hash
        ? this.#pass(hash, now)
        : undefined
      if (!pass)
        return fail('not_entered')
      const existing = findMessage(this.#sql, input.id)
      if (existing) {
        return existing.kind === 'image' && existing.sender === pass.user_id && storedBody(this.#sql, input.id) === input.body
          ? ok(null)
          : fail('duplicate')
      }
      if (!fitsImage(this.#sql, input.body.length + input.thumbnail.byteLength + input.image.byteLength, now))
        return fail('storage_full')
      return ok(insertImage(this.#sql, { ...input, sender: pass.user_id, now }))
    })
    if (!result.ok)
      return result
    if (result.value) {
      this.#broadcast({ t: 'message', message: result.value })
      this.#announce(result.value)
    }
    return ok(null)
  }

  async images(input: { passToken: string | undefined, before: number | undefined }): Promise<Result<ImagesResponse>> {
    const hash = input.passToken
      ? await hashToken(input.passToken)
      : undefined
    const pass = hash
      ? this.#pass(hash, Date.now())
      : undefined
    return pass
      ? ok(imagesBefore(this.#sql, input.before))
      : fail('not_entered')
  }

  async image(input: { passToken: string | undefined, id: string, part: ImagePart }): Promise<Result<ArrayBuffer>> {
    const hash = input.passToken
      ? await hashToken(input.passToken)
      : undefined
    const pass = hash
      ? this.#pass(hash, Date.now())
      : undefined
    if (!pass)
      return fail('not_entered')
    const data = readImage(this.#sql, input.id, input.part)
    return data
      ? ok(data)
      : fail('not_found')
  }

  async profile(passToken: string | undefined): Promise<Result<ProfileResponse>> {
    const hash = passToken
      ? await hashToken(passToken)
      : undefined
    const pass = hash
      ? this.#pass(hash, Date.now())
      : undefined
    if (!pass)
      return fail('not_entered')
    const row = this.#sql.exec<{ name: string | null, display_name: string | null, icon: string | null }>(
      'SELECT name, display_name, icon FROM users WHERE id = ?',
      pass.user_id,
    ).one()
    return ok({ name: row.name, displayName: row.display_name, icon: row.icon })
  }

  async setProfile(input: { passToken: string | undefined, profile: ProfileRequest }): Promise<Result<null>> {
    const hash = input.passToken
      ? await hashToken(input.passToken)
      : undefined
    const { displayName, icon } = input.profile
    const result = this.ctx.storage.transactionSync((): Result<null> => {
      const pass = hash
        ? this.#pass(hash, Date.now())
        : undefined
      if (!pass)
        return fail('not_entered')
      if (displayName !== undefined)
        this.#sql.exec('UPDATE users SET display_name = ? WHERE id = ?', displayName, pass.user_id)
      if (icon !== undefined)
        this.#sql.exec('UPDATE users SET icon = ?, icon_version = icon_version + 1 WHERE id = ?', icon, pass.user_id)
      return ok(null)
    })
    if (result.ok) {
      this.#broadcast({
        t: 'members',
        members: chatMembers(this.#sql),
      })
    }
    return result
  }

  async icon(input: { passToken: string | undefined, userId: string }): Promise<Result<IconResponse>> {
    const hash = input.passToken
      ? await hashToken(input.passToken)
      : undefined
    const pass = hash
      ? this.#pass(hash, Date.now())
      : undefined
    if (!pass)
      return fail('not_entered')
    const row = this.#sql.exec<{ icon: string | null, icon_version: number }>(
      'SELECT icon, icon_version FROM users WHERE id = ?',
      input.userId,
    ).toArray()[0]
    return row?.icon
      ? ok({ version: row.icon_version, icon: row.icon })
      : fail('not_found')
  }

  async pushKey(passToken: string | undefined): Promise<Result<PushKeyResponse>> {
    const hash = passToken
      ? await hashToken(passToken)
      : undefined
    const pass = hash
      ? this.#pass(hash, Date.now())
      : undefined
    if (!pass)
      return fail('not_entered')
    const { publicKey } = readVapidKeys(this.#sql) ?? keepVapidKeys(this.#sql, await newVapidKeys())
    return ok({ publicKey })
  }

  async savePush(input: { passToken: string | undefined, origin: string, subscription: SavePushRequest }): Promise<Result<null>> {
    const hash = input.passToken
      ? await hashToken(input.passToken)
      : undefined
    const result = this.ctx.storage.transactionSync((): Result<number> => {
      const pass = hash
        ? this.#pass(hash, Date.now())
        : undefined
      if (!pass)
        return fail('not_entered')
      if (!readVapidKeys(this.#sql))
        return fail('bad_request')
      return saveSubscription(this.#sql, pass.id, input.origin, input.subscription)
        ? ok(pass.id)
        : fail('push_expired')
    })
    if (!result.ok)
      return result
    if (this.#waitingPushes().some(push => push.passId === result.value))
      this.#wake(Date.now() + READ_GRACE)
    return ok(null)
  }

  async removePush(passToken: string | undefined): Promise<Result<null>> {
    const hash = passToken
      ? await hashToken(passToken)
      : undefined
    const pass = hash
      ? this.#pass(hash, Date.now())
      : undefined
    if (!pass)
      return fail('not_entered')
    removeSubscription(this.#sql, pass.id)
    return ok(null)
  }

  async leave(passToken: string | undefined): Promise<Result<null>> {
    const hash = passToken
      ? await hashToken(passToken)
      : undefined
    const result = this.#settled(this.ctx.storage.transactionSync((): Result<string> => {
      const member = this.#recentlyAuthenticated(hash, Date.now())
      if (!member.ok)
        return member
      if (member.value.admin === 1 && this.#activeAdmins() <= 1)
        return fail('last_admin')
      this.#suspend(member.value.user_id)
      return ok(member.value.user_id)
    }), target => ({ kind: 'left', target }))
    return result.ok
      ? ok(null)
      : result
  }

  async invitePeek(inviteId: string): Promise<Result<{ roomName: string }>> {
    const room = this.#room()
    if (!room)
      return fail('invite_unavailable')
    const invite = this.#usableInvite(inviteId, Date.now())
    return invite.ok
      ? ok({ roomName: room.name })
      : invite
  }

  async inviteOpen(input: { inviteId: string, verifier: string, rpId: string }): Promise<Result<{ options: CreationOptionsJSON, userId: string, wrappedKey: WrappedKey }>> {
    const verifierHash = await hashToken(input.verifier)
    const now = Date.now()
    const room = this.#room()
    if (!room)
      return fail('invite_unavailable')
    const invite = this.#checkInvite(input.inviteId, verifierHash, now)
    if (!invite.ok)
      return invite
    const userId = invite.value.user_id
    return ok({
      userId,
      wrappedKey: { keyVersion: invite.value.key_version, data: invite.value.wrapped_key },
      options: creationOptions({
        room,
        userId,
        rpId: input.rpId,
        challenge: await issueChallenge(room.challenge_key, 'invite', now + CHALLENGE_LIFETIME),
        excludeCredentials: [],
      }),
    })
  }

  async inviteFinish(input: {
    inviteId: string
    verifier: string
    rp: RelyingParty
    response: RegistrationResponseJSON
    wrappedKey: WrappedKey
    device: string
  }): Promise<Result<Entered>> {
    const verifierHash = await hashToken(input.verifier)
    const room = this.#room()
    if (!room)
      return fail('invite_unavailable')
    const early = this.#checkInvite(input.inviteId, verifierHash, Date.now())
    if (!early.ok)
      return early
    const challenge = await readChallenge(room.challenge_key, input.response.response.clientDataJSON, 'invite', Date.now())
    if (!challenge)
      return fail('challenge_expired')

    let info: RegistrationInfo
    try {
      info = await verifyRegistration(input.rp, challenge.text, input.response)
    }
    catch {
      return fail('verification_failed')
    }
    const passToken = randomToken()
    const passHash = await hashToken(passToken)

    return this.#settled(this.ctx.storage.transactionSync(() => {
      const now = Date.now()
      const invite = this.#checkInvite(input.inviteId, verifierHash, now)
      if (!invite.ok)
        return invite
      const userId = invite.value.user_id
      const user = this.#sql.exec<{ admin: number }>(`SELECT admin FROM users WHERE id = ? AND status = 'invited'`, userId).toArray()[0]
      if (!user)
        return fail('invite_unavailable')
      if (!this.#useChallenge(challenge, now))
        return fail('challenge_expired')
      if (!this.#insertPasskey(userId, info, input.wrappedKey, now))
        return fail('verification_failed')
      this.#sql.exec(`UPDATE users SET status = 'active' WHERE id = ?`, userId)
      this.#sql.exec('DELETE FROM invites WHERE user_id = ?', userId)
      this.#issuePass(passHash, userId, input.device, now)
      return ok({
        session: this.#sessionOf(room, userId, user.admin === 1),
        passToken,
      })
    }), entered => ({ kind: 'joined', target: entered.session.userId }))
  }

  async deleteRoom(passToken: string | undefined): Promise<Result<null>> {
    const hash = passToken
      ? await hashToken(passToken)
      : undefined
    const admin = this.#admin(hash, Date.now())
    if (!admin.ok)
      return admin
    await this.#erase()
    return ok(null)
  }

  async erase(): Promise<void> {
    await this.#erase()
  }

  async wake(): Promise<boolean> {
    this.#wakeForLife()
    return this.#created
  }

  async moved(alias: string | null): Promise<void> {
    if (!this.#room())
      return
    const changed = this.ctx.storage.transactionSync(() => {
      const known = this.#sql.exec('UPDATE room SET alias = ?1 WHERE alias IS NOT ?1 RETURNING id', alias).toArray()
      if (known.length > 0)
        this.#sql.exec('DELETE FROM passes')
      return known.length > 0
    })
    if (changed)
      this.#endAll('moved')
  }

  async setCapacity(capacity: number): Promise<StorageUse | undefined> {
    if (!this.#room())
      return undefined
    fixCapacity(this.#sql, capacity)
    return storageUse(this.#sql)
  }

  async overview(): Promise<RoomOverview | undefined> {
    if (!this.#room())
      return undefined
    const now = Date.now()
    expandCapacity(this.#sql, now)
    const { created_at, setup_expires_at } = this.#sql.exec<{ created_at: number, setup_expires_at: number | null }>(
      'SELECT created_at, setup_expires_at FROM room',
    ).one()
    const members = this.#sql.exec<{ status: MemberStatus, n: number }>('SELECT status, COUNT(*) AS n FROM users GROUP BY status').toArray()
    const counted = (status: MemberStatus) => members.find(row => row.status === status)?.n ?? 0
    const next = nextStep(this.#sql)!
    return {
      createdAt: created_at,
      ready: setup_expires_at === null,
      members: {
        active: counted('active'),
        invited: counted('invited'),
        suspended: counted('suspended'),
      },
      storage: storageUse(this.#sql),
      lastWrittenAt: lastWritten(this.#sql)?.at ?? null,
      next: { act: next.act, at: next.at },
    }
  }

  #room(): RoomRow | undefined {
    return this.#created
      ? this.#sql.exec<RoomRow>(`SELECT ${ROOM_COLUMNS} FROM room WHERE closed_at IS NULL`).toArray()[0]
      : undefined
  }

  #roomInSetup(tokenHash: string, now: number): RoomRow | undefined {
    return this.#created
      ? this.#sql.exec<RoomRow>(
        `SELECT ${ROOM_COLUMNS} FROM room WHERE setup_token_hash = ? AND setup_expires_at > ? AND closed_at IS NULL`,
        tokenHash,
        now,
      ).toArray()[0]
      : undefined
  }

  #sessionOf(room: RoomRow, userId: string, admin: boolean): RoomSession {
    return { userId, admin, roomName: room.name }
  }

  #pass(tokenHash: string, now: number): PassRow | undefined {
    if (!this.#created)
      return undefined
    const pass = this.#sql.exec<PassRow>(
      `SELECT passes.id, passes.user_id, passes.created_at, passes.last_used_at, users.admin
       FROM passes JOIN users ON users.id = passes.user_id
       WHERE passes.token_hash = ? AND users.status = 'active'`,
      tokenHash,
    ).toArray()[0]
    if (!pass)
      return undefined
    if (now - pass.last_used_at >= PASS_IDLE_LIFETIME) {
      this.#sql.exec('DELETE FROM passes WHERE id = ?', pass.id)
      return undefined
    }
    return pass
  }

  #recentlyAuthenticated(tokenHash: string | undefined, now: number): Result<PassRow> {
    const pass = tokenHash
      ? this.#pass(tokenHash, now)
      : undefined
    if (!pass)
      return fail('not_entered')
    return now - pass.created_at < RECENT_AUTH_LIFETIME
      ? ok(pass)
      : fail('auth_required')
  }

  #admin(tokenHash: string | undefined, now: number): Result<PassRow> {
    const pass = tokenHash
      ? this.#pass(tokenHash, now)
      : undefined
    if (!pass)
      return fail('not_entered')
    if (pass.admin !== 1)
      return fail('forbidden')
    return now - pass.created_at < RECENT_AUTH_LIFETIME
      ? ok(pass)
      : fail('auth_required')
  }

  async #asAdmin(passToken: string | undefined, action: (admin: PassRow, now: number) => RoomError | void, notice?: () => Notice | undefined): Promise<Result<AdminState>> {
    const hash = passToken
      ? await hashToken(passToken)
      : undefined
    return this.#settled(this.#adminTransaction(hash, action), notice)
  }

  #adminTransaction(hash: string | undefined, action: (admin: PassRow, now: number) => RoomError | void): Result<AdminState> {
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now()
      const admin = this.#admin(hash, now)
      if (!admin.ok)
        return admin
      const error = action(admin.value, now)
      return error
        ? fail(error)
        : ok(this.#adminState(admin.value, now))
    })
  }

  #member(userId: string): { admin: number, status: MemberStatus } | undefined {
    return this.#sql.exec<{ admin: number, status: MemberStatus }>('SELECT admin, status FROM users WHERE id = ?', userId).toArray()[0]
  }

  #activeAdmins(): number {
    return this.#sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM users WHERE admin = 1 AND status = 'active'`).one().n
  }

  #suspend(userId: string): void {
    this.#sql.exec('DELETE FROM passkeys WHERE user_id = ?', userId)
    this.#sql.exec('DELETE FROM passes WHERE user_id = ?', userId)
    this.#sql.exec('DELETE FROM invites WHERE user_id = ?', userId)
    this.#sql.exec(`UPDATE users SET status = 'suspended', admin = 0 WHERE id = ?`, userId)
  }

  #passesOf(userId: string, currentId: number | undefined): PassSummary[] {
    return this.#sql.exec<{ id: number, device: string, created_at: number, last_used_at: number }>(
      'SELECT id, device, created_at, last_used_at FROM passes WHERE user_id = ? ORDER BY last_used_at DESC, id DESC',
      userId,
    ).toArray().map(row => ({
      id: row.id,
      device: row.device,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      current: row.id === currentId,
    }))
  }

  #joiningPaused(): boolean {
    return this.#sql.exec<{ joining_paused: number }>('SELECT joining_paused FROM room').one().joining_paused === 1
  }

  #adminState(admin: PassRow, now: number): AdminState {
    expandCapacity(this.#sql, now)
    const { name, passphrase } = this.#sql.exec<{ name: string, passphrase: string | null }>('SELECT name, passphrase FROM room').one()
    const members = this.#sql.exec<{
      id: string
      name: string | null
      admin: number
      status: MemberStatus
      expires_at: number | null
      failures: number | null
    }>(
      `SELECT users.id, users.name, users.admin, users.status, invites.expires_at, invites.failures
       FROM users LEFT JOIN invites ON invites.user_id = users.id AND invites.expires_at > ?
       ORDER BY users.position`,
      now,
    ).toArray().map((row): AdminMember => ({
      userId: row.id,
      name: row.name,
      admin: row.admin === 1,
      status: row.status,
      invite: row.expires_at === null
        ? null
        : { expiresAt: row.expires_at, failures: row.failures ?? 0 },
      passes: this.#passesOf(row.id, admin.id),
    }))
    return {
      userId: admin.user_id,
      roomName: name,
      passphrase,
      joiningPaused: this.#joiningPaused(),
      members,
      memberLimit: MEMBER_LIMIT,
      storage: storageUse(this.#sql),
      deletion: plannedDeletion(this.#sql),
    }
  }

  #invite(inviteId: string, now: number): InviteRow | undefined {
    return this.#sql.exec<InviteRow>(
      'SELECT user_id, verifier_hash, wrapped_key, key_version, failures FROM invites WHERE id = ? AND expires_at > ?',
      inviteId,
      now,
    ).toArray()[0]
  }

  #usableInvite(inviteId: string, now: number): Result<InviteRow> {
    const invite = this.#invite(inviteId, now)
    if (!invite)
      return fail('invite_unavailable')
    return this.#joiningPaused()
      ? fail('joining_paused')
      : ok(invite)
  }

  #checkInvite(inviteId: string, verifierHash: string, now: number): Result<InviteRow> {
    const usable = this.#usableInvite(inviteId, now)
    if (!usable.ok)
      return usable
    const invite = usable.value
    if (invite.verifier_hash === verifierHash)
      return ok(invite)
    const failures = invite.failures + 1
    if (failures >= INVITE_FAILURE_LIMIT)
      this.#sql.exec('DELETE FROM invites WHERE user_id = ?', invite.user_id)
    else
      this.#sql.exec('UPDATE invites SET failures = ? WHERE user_id = ?', failures, invite.user_id)
    return { ok: false, error: 'wrong_passphrase', remaining: INVITE_FAILURE_LIMIT - failures }
  }

  #issuePass(tokenHash: string, userId: string, device: string, now: number): void {
    this.#sql.exec(
      'INSERT INTO passes (token_hash, user_id, device, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)',
      tokenHash,
      userId,
      device,
      now,
      now,
    )
    this.#sql.exec(
      `DELETE FROM passes WHERE user_id = ?1 AND id NOT IN (
         SELECT id FROM passes WHERE user_id = ?1 ORDER BY last_used_at DESC, id DESC LIMIT ?2
       )`,
      userId,
      PASS_LIMIT,
    )
  }

  #passkey(id: string): PasskeyRow | undefined {
    return this.#sql.exec<PasskeyRow>(
      'SELECT id, user_id, public_key, counter, transports, wrapped_key, key_version FROM passkeys WHERE id = ?',
      id,
    ).toArray()[0]
  }

  #insertPasskey(userId: string, info: RegistrationInfo, wrappedKey: WrappedKey, now: number): boolean {
    return this.#sql.exec(
      `INSERT INTO passkeys (id, user_id, public_key, counter, transports, aaguid, backed_up, wrapped_key, key_version, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING RETURNING id`,
      info.credential.id,
      userId,
      info.credential.publicKey.slice().buffer,
      info.credential.counter,
      JSON.stringify(info.credential.transports ?? []),
      info.aaguid,
      info.credentialBackedUp
        ? 1
        : 0,
      wrappedKey.data,
      wrappedKey.keyVersion,
      now,
      now,
    ).toArray().length === 1
  }

  #passkeySummary(userId: string): PasskeysResponse {
    const { count } = this.#sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM passkeys WHERE user_id = ?', userId).one()
    return { count, limit: PASSKEY_LIMIT }
  }

  #descriptors(userId: string): CredentialDescriptorJSON[] {
    return this.#sql.exec<{ id: string, transports: string }>(
      'SELECT id, transports FROM passkeys WHERE user_id = ? ORDER BY created_at',
      userId,
    ).toArray().map(row => ({
      type: 'public-key',
      id: row.id,
      transports: JSON.parse(row.transports) as string[],
    }))
  }

  #useChallenge(challenge: Challenge, now: number): boolean {
    this.#sql.exec('DELETE FROM used_challenges WHERE expires_at <= ?', now)
    if (challenge.expiresAt <= now)
      return false
    const inserted = this.#sql.exec(
      'INSERT INTO used_challenges (nonce, expires_at) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING nonce',
      challenge.nonce,
      challenge.expiresAt,
    ).toArray()
    return inserted.length === 1
  }
}
