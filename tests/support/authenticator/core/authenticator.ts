import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server'
import type { Bytes } from './bytes.ts'
import type { CborValue } from './cbor.ts'
import { concat, fromBase64Url, randomBytes, sha256, toBase64Url, utf8 } from './bytes.ts'
import { encodeCbor } from './cbor.ts'

export type PrfSupport = 'full' | 'get-only' | 'none' | 'absent'

export type AuthenticatorErrorName =
  | 'NotAllowedError'
  | 'InvalidStateError'
  | 'SecurityError'
  | 'NotSupportedError'

export class AuthenticatorError extends Error {
  override readonly name: AuthenticatorErrorName

  constructor(name: AuthenticatorErrorName, message: string) {
    super(message)
    this.name = name
  }
}

export interface SoftAuthenticatorOptions {
  prf?: PrfSupport
  synced?: boolean
  attachment?: 'platform' | 'cross-platform'
  honorsSignals?: boolean
  counts?: boolean
}

export interface SoftCredential {
  id: string
  rpId: string
  userHandle: string
  userName: string
  userDisplayName: string
}

interface StoredCredential extends SoftCredential {
  privateKey: CryptoKey
  publicKey: CryptoKey
  prfKey: Bytes
  order: number
}

export type Operation = 'create' | 'get'

export interface PrfValues {
  first: string
  second?: string
}

export interface PrfInput {
  eval?: PrfValues
  evalByCredential?: Record<string, PrfValues>
}

export interface ExtensionInputs {
  prf?: PrfInput
  credProps?: boolean
}

export type CreationOptions = Omit<PublicKeyCredentialCreationOptionsJSON, 'extensions'> & { extensions?: ExtensionInputs }
export type RequestOptions = Omit<PublicKeyCredentialRequestOptionsJSON, 'extensions'> & { extensions?: ExtensionInputs }

const FLAG_USER_PRESENT = 0x01
const FLAG_USER_VERIFIED = 0x04
const FLAG_BACKUP_ELIGIBLE = 0x08
const FLAG_BACKUP_STATE = 0x10
const FLAG_ATTESTED_DATA = 0x40

const ES256 = -7
const AAGUID = new Uint8Array(16)
const PRF_CONTEXT = concat(utf8('WebAuthn PRF'), Uint8Array.of(0))

function derInteger(value: Uint8Array): Bytes {
  let start = 0
  while (start < value.length - 1 && value[start] === 0)
    start++
  const trimmed = value.subarray(start)
  const body = trimmed[0]! & 0x80
    ? concat(Uint8Array.of(0), trimmed)
    : trimmed
  return concat(Uint8Array.of(0x02, body.length), body)
}

function derSignature(raw: Uint8Array): Bytes {
  const body = concat(derInteger(raw.subarray(0, 32)), derInteger(raw.subarray(32)))
  return concat(Uint8Array.of(0x30, body.length), body)
}

export class SoftAuthenticator {
  prf: PrfSupport
  readonly synced: boolean
  readonly attachment: 'platform' | 'cross-platform'
  select: ((candidates: SoftCredential[]) => SoftCredential) | undefined

  honorsSignals: boolean

  readonly operations: Operation[] = []
  readonly signals: string[] = []

  readonly #counts: boolean
  readonly #credentials = new Map<string, StoredCredential>()
  #signatures = 0
  #order = 0
  #nextFailure: { name: AuthenticatorErrorName, operation: Operation | undefined } | undefined

  constructor(options: SoftAuthenticatorOptions = {}) {
    this.prf = options.prf ?? 'full'
    this.synced = options.synced ?? true
    this.attachment = options.attachment ?? 'platform'
    this.honorsSignals = options.honorsSignals ?? true
    this.#counts = options.counts ?? false
  }

  #signCount(): Bytes {
    const bytes = new Uint8Array(4)
    if (this.#counts)
      new DataView(bytes.buffer).setUint32(0, ++this.#signatures)
    return bytes
  }

  credentials(): SoftCredential[] {
    return [
      ...this.#credentials.values(),
    ].map(({ id, rpId, userHandle, userName, userDisplayName }) => ({
      id,
      rpId,
      userHandle,
      userName,
      userDisplayName,
    }))
  }

  remove(id: string): boolean {
    return this.#credentials.delete(id)
  }

  signalUnknown(rpId: string, credentialId: string): void {
    this.signals.push(credentialId)
    if (this.honorsSignals && this.#credentials.get(credentialId)?.rpId === rpId)
      this.#credentials.delete(credentialId)
  }

  signalUserDetails(rpId: string, userHandle: string, name: string, displayName: string): void {
    for (const credential of this.#credentials.values()) {
      if (this.honorsSignals && credential.rpId === rpId && credential.userHandle === userHandle) {
        credential.userName = name
        credential.userDisplayName = displayName
      }
    }
  }

  signalAllAccepted(rpId: string, userHandle: string, accepted: string[]): void {
    for (const credential of this.credentials()) {
      if (credential.rpId === rpId && credential.userHandle === userHandle && !accepted.includes(credential.id))
        this.signalUnknown(rpId, credential.id)
    }
  }

  failNext(name: AuthenticatorErrorName = 'NotAllowedError', operation?: Operation): void {
    this.#nextFailure = { name, operation }
  }

  async create(origin: string, options: CreationOptions): Promise<RegistrationResponseJSON> {
    this.#consumeFailure('create')
    const rpId = this.#resolveRpId(origin, options.rp.id)
    if (!options.pubKeyCredParams.some(param => param.type === 'public-key' && param.alg === ES256))
      throw new AuthenticatorError('NotSupportedError', 'No supported algorithm was requested')

    const stored = [
      ...this.#credentials.values(),
    ].filter(credential => credential.rpId === rpId)
    const excluded = new Set((options.excludeCredentials ?? []).map(descriptor => descriptor.id))
    if (stored.some(credential => excluded.has(credential.id)))
      throw new AuthenticatorError('InvalidStateError', 'A credential for this relying party already exists')
    for (const credential of stored) {
      if (credential.userHandle === options.user.id)
        this.#credentials.delete(credential.id)
    }

    const keyPair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    ) as CryptoKeyPair
    const rawId = randomBytes(32)
    const credential: StoredCredential = {
      id: toBase64Url(rawId),
      rpId,
      userHandle: options.user.id,
      userName: options.user.name,
      userDisplayName: options.user.displayName,
      privateKey: keyPair.privateKey,
      publicKey: keyPair.publicKey,
      prfKey: randomBytes(32),
      order: this.#order++,
    }
    this.#credentials.set(credential.id, credential)
    this.operations.push('create')

    const point = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey) as ArrayBuffer)
    const coseKey = encodeCbor(new Map<number, CborValue>([
      [1, 2],
      [3, ES256],
      [-1, 1],
      [
        -2,
        point.subarray(1, 33),
      ],
      [
        -3,
        point.subarray(33, 65),
      ],
    ]))
    const authenticatorData = concat(
      await sha256(utf8(rpId)),
      Uint8Array.of(this.#flags() | FLAG_ATTESTED_DATA),
      this.#signCount(),
      AAGUID,
      Uint8Array.of(rawId.length >> 8, rawId.length & 0xFF),
      rawId,
      coseKey,
    )
    const attestationObject = encodeCbor(new Map<string, CborValue>([
      ['fmt', 'none'],
      [
        'attStmt',
        new Map<string, CborValue>(),
      ],
      ['authData', authenticatorData],
    ]))
    const clientDataJSON = utf8(JSON.stringify({
      type: 'webauthn.create',
      challenge: options.challenge,
      origin,
      crossOrigin: false,
    }))

    const extensions: Record<string, unknown> = {}
    const prf = options.extensions?.prf
    if (prf && this.prf !== 'absent') {
      const results = this.prf === 'full' && prf.eval
        ? await this.#evaluatePrf(credential, prf.eval)
        : undefined
      extensions.prf = {
        enabled: this.prf !== 'none',
        ...(results
          ? { results }
          : {}),
      }
    }
    if (options.extensions?.credProps)
      extensions.credProps = { rk: true }

    return {
      id: credential.id,
      rawId: credential.id,
      type: 'public-key',
      authenticatorAttachment: this.attachment,
      response: {
        clientDataJSON: toBase64Url(clientDataJSON),
        attestationObject: toBase64Url(attestationObject),
        authenticatorData: toBase64Url(authenticatorData),
        transports: this.attachment === 'platform'
          ? ['internal', 'hybrid']
          : ['usb'],
        publicKeyAlgorithm: ES256,
        publicKey: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey) as ArrayBuffer)),
      },
      clientExtensionResults: extensions,
    }
  }

  canAnswer(origin: string, options: RequestOptions): boolean {
    return this.#candidates(this.#resolveRpId(origin, options.rpId), options).length > 0
  }

  async get(origin: string, options: RequestOptions): Promise<AuthenticationResponseJSON> {
    this.#consumeFailure('get')
    const rpId = this.#resolveRpId(origin, options.rpId)

    const candidates = this.#candidates(rpId, options)
    if (candidates.length === 0)
      throw new AuthenticatorError('NotAllowedError', 'No matching credential')
    const credential = this.select
      ? this.#credentials.get(this.select(candidates).id) ?? candidates[0]!
      : candidates[0]!

    this.operations.push('get')

    const authenticatorData = concat(
      await sha256(utf8(rpId)),
      Uint8Array.of(this.#flags()),
      this.#signCount(),
    )
    const clientDataJSON = utf8(JSON.stringify({
      type: 'webauthn.get',
      challenge: options.challenge,
      origin,
      crossOrigin: false,
    }))
    const signature = derSignature(new Uint8Array(await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      credential.privateKey,
      concat(authenticatorData, await sha256(clientDataJSON)),
    )))

    const extensions: Record<string, unknown> = {}
    const prf = options.extensions?.prf
    const values = prf?.evalByCredential?.[credential.id] ?? prf?.eval
    if (prf && this.prf !== 'absent') {
      extensions.prf = values && (this.prf === 'full' || this.prf === 'get-only')
        ? { results: await this.#evaluatePrf(credential, values) }
        : {}
    }

    return {
      id: credential.id,
      rawId: credential.id,
      type: 'public-key',
      authenticatorAttachment: this.attachment,
      response: {
        clientDataJSON: toBase64Url(clientDataJSON),
        authenticatorData: toBase64Url(authenticatorData),
        signature: toBase64Url(signature),
        userHandle: credential.userHandle,
      },
      clientExtensionResults: extensions,
    }
  }

  #candidates(rpId: string, options: RequestOptions): StoredCredential[] {
    let candidates = [
      ...this.#credentials.values(),
    ].filter(credential => credential.rpId === rpId)
    if (options.allowCredentials?.length) {
      const allowed = new Set(options.allowCredentials.map(descriptor => descriptor.id))
      candidates = candidates.filter(credential => allowed.has(credential.id))
    }
    return candidates.sort((a, b) => b.order - a.order)
  }

  #consumeFailure(operation: Operation): void {
    const failure = this.#nextFailure
    if (!failure || (failure.operation && failure.operation !== operation))
      return
    this.#nextFailure = undefined
    throw new AuthenticatorError(failure.name, 'The operation was refused')
  }

  #resolveRpId(origin: string, requested: string | undefined): string {
    const { hostname } = new URL(origin)
    const rpId = requested ?? hostname
    if (hostname !== rpId && !hostname.endsWith(`.${rpId}`))
      throw new AuthenticatorError('SecurityError', `"${rpId}" is not a valid relying party ID for ${origin}`)
    return rpId
  }

  #flags(): number {
    const base = FLAG_USER_PRESENT | FLAG_USER_VERIFIED
    return this.synced
      ? base | FLAG_BACKUP_ELIGIBLE | FLAG_BACKUP_STATE
      : base
  }

  async #evaluatePrf(credential: StoredCredential, values: PrfValues): Promise<PrfValues> {
    const key = await crypto.subtle.importKey('raw', credential.prfKey, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    const evaluate = async (input: string): Promise<string> => {
      const salt = await sha256(concat(PRF_CONTEXT, fromBase64Url(input)))
      return toBase64Url(new Uint8Array(await crypto.subtle.sign('HMAC', key, salt)))
    }
    return {
      first: await evaluate(values.first),
      ...(values.second
        ? { second: await evaluate(values.second) }
        : {}),
    }
  }
}
