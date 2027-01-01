import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import type { CreationOptionsJSON, CredentialDescriptorJSON, PasskeysResponse, RequestOptionsJSON, RoomSession, WrappedKey } from '../../shared/api.ts'
import type { RelyingParty } from '../webauthn.ts'
import type { Challenge } from './challenge.ts'
import { DurableObject } from 'cloudflare:workers'
import { PASSKEY_LIMIT } from '../../shared/api.ts'
import { randomToken } from '../../shared/base64url.ts'
import { encodeUserHandle, newUserId } from '../../shared/handle.ts'
import { hashToken } from '../tokens.ts'
import { verifyAuthentication, verifyRegistration } from '../webauthn.ts'
import { issueChallenge, newChallengeKey, readChallenge } from './challenge.ts'
import { migrate } from './schema.ts'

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

export type RoomError =
  | 'room_exists'
  | 'room_not_found'
  | 'setup_unavailable'
  | 'challenge_expired'
  | 'verification_failed'
  | 'unknown_credential'
  | 'not_entered'
  | 'auth_required'
  | 'passkey_limit'

export type Result<T> =
  | { ok: true, value: T }
  | { ok: false, error: RoomError }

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
  readonly #schemaVersion: number

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.#schemaVersion = migrate(ctx.storage)
    this.#sql = ctx.storage.sql
  }

  schemaVersion(): number {
    return this.#schemaVersion
  }

  async create(input: { roomId: string, name: string }): Promise<Result<{ setupToken: string }>> {
    const setupToken = randomToken()
    const hash = await hashToken(setupToken)
    const now = Date.now()
    if (this.#room())
      return fail('room_exists')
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
      this.#sql.exec('INSERT INTO users (id, admin, created_at) VALUES (?, 1, ?)', userId, now)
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
    const known = this.#passkey(input.response.id)
    if (!known)
      return fail('unknown_credential')

    const handle = input.response.response.userHandle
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

    return this.ctx.storage.transactionSync(() => {
      const now = Date.now()
      const passkey = this.#passkey(known.id)
      const user = passkey && this.#sql.exec<{ admin: number }>('SELECT admin FROM users WHERE id = ?', passkey.user_id).toArray()[0]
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
      if (replacedHash)
        this.#sql.exec('DELETE FROM passes WHERE token_hash = ?', replacedHash)
      this.#issuePass(passHash, passkey.user_id, input.device, now)
      return ok({
        session: this.#sessionOf(room, passkey.user_id, user.admin === 1),
        passToken,
        wrappedKey: { keyVersion: passkey.key_version, data: passkey.wrapped_key },
      })
    })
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

  #room(): RoomRow | undefined {
    return this.#sql.exec<RoomRow>(`SELECT ${ROOM_COLUMNS} FROM room`).toArray()[0]
  }

  #roomInSetup(tokenHash: string, now: number): RoomRow | undefined {
    return this.#sql.exec<RoomRow>(
      `SELECT ${ROOM_COLUMNS} FROM room WHERE setup_token_hash = ? AND setup_expires_at > ?`,
      tokenHash,
      now,
    ).toArray()[0]
  }

  #sessionOf(room: RoomRow, userId: string, admin: boolean): RoomSession {
    return { userId, admin, roomName: room.name }
  }

  #pass(tokenHash: string, now: number): PassRow | undefined {
    const pass = this.#sql.exec<PassRow>(
      `SELECT passes.id, passes.user_id, passes.created_at, passes.last_used_at, users.admin
       FROM passes JOIN users ON users.id = passes.user_id
       WHERE passes.token_hash = ?`,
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
