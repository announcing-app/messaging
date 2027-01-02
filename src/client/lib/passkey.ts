import type { AuthenticationJSON, CreationOptionsJSON, CredentialDescriptorJSON, RegistrationJSON, RequestOptionsJSON } from '../../shared/api.ts'
import type { KeyBinding } from '../crypto/master.ts'
import { fromBase64Url, randomBytes, toBase64Url } from '../../shared/base64url.ts'
import { encodeUserHandle } from '../../shared/handle.ts'
import { PRF_SALT } from '../crypto/master.ts'
import { BASE_DOMAIN } from './domain.ts'

export type PasskeyFailure = 'cancelled' | 'excluded' | 'unsupported' | 'failed'

export interface CreatedPasskey {
  credential: RegistrationJSON
  prfEnabled: boolean
  prf: ArrayBuffer | undefined
}

export interface UsedPasskey {
  credential: AuthenticationJSON
  userHandle: ArrayBuffer | undefined
  prf: ArrayBuffer | undefined
}

type PasskeyRequest = Pick<RequestOptionsJSON, 'challenge' | 'allowCredentials'>

const PRF_INPUT = {
  prf: {
    eval: { first: PRF_SALT },
  },
}

function descriptors(list: CredentialDescriptorJSON[]): PublicKeyCredentialDescriptor[] {
  return list.map(descriptor => ({
    type: 'public-key',
    id: fromBase64Url(descriptor.id),
    transports: descriptor.transports as AuthenticatorTransport[] | undefined,
  }))
}

function copy(source: BufferSource | undefined): ArrayBuffer | undefined {
  if (!source)
    return undefined
  const view = source instanceof ArrayBuffer
    ? new Uint8Array(source)
    : new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
  return view.slice().buffer
}

function prfOutput(credential: PublicKeyCredential): { enabled: boolean, first: ArrayBuffer | undefined } {
  const prf = credential.getClientExtensionResults().prf
  return {
    enabled: prf?.enabled === true,
    first: copy(prf?.results?.first),
  }
}

export async function once<T>(secret: ArrayBuffer, use: (secret: ArrayBuffer) => Promise<T>): Promise<T> {
  try {
    return await use(secret)
  }
  finally {
    new Uint8Array(secret).fill(0)
  }
}

export function passkeysAvailable(): boolean {
  return typeof PublicKeyCredential === 'function' && typeof navigator.credentials?.create === 'function'
}

export function passkeyFailure(error: unknown): PasskeyFailure {
  const name = error instanceof Error
    ? error.name
    : ''
  if (name === 'NotAllowedError' || name === 'AbortError')
    return 'cancelled'
  if (name === 'InvalidStateError')
    return 'excluded'
  if (name === 'NotSupportedError')
    return 'unsupported'
  return 'failed'
}

export async function createPasskey(options: CreationOptionsJSON, member: KeyBinding): Promise<CreatedPasskey> {
  if (options.user.id !== encodeUserHandle(member))
    throw new TypeError('This passkey would belong to somebody else')
  const credential = await navigator.credentials.create({
    publicKey: {
      rp: { id: BASE_DOMAIN, name: options.rp.name },
      user: {
        id: fromBase64Url(options.user.id),
        name: options.user.name,
        displayName: options.user.displayName,
      },
      challenge: fromBase64Url(options.challenge),
      pubKeyCredParams: options.pubKeyCredParams,
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      excludeCredentials: descriptors(options.excludeCredentials),
      extensions: PRF_INPUT,
    },
  }) as PublicKeyCredential
  const response = credential.response as AuthenticatorAttestationResponse
  const prf = prfOutput(credential)
  return {
    credential: {
      id: credential.id,
      rawId: toBase64Url(credential.rawId),
      type: 'public-key',
      authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
      response: {
        clientDataJSON: toBase64Url(response.clientDataJSON),
        attestationObject: toBase64Url(response.attestationObject),
        transports: typeof response.getTransports === 'function'
          ? response.getTransports()
          : [],
      },
    },
    prfEnabled: prf.enabled || prf.first !== undefined,
    prf: prf.first,
  }
}

export async function usePasskey(options: PasskeyRequest, extensions: { prf: boolean } = { prf: true }): Promise<UsedPasskey> {
  const credential = await navigator.credentials.get({
    publicKey: {
      rpId: BASE_DOMAIN,
      challenge: fromBase64Url(options.challenge),
      userVerification: 'required',
      allowCredentials: descriptors(options.allowCredentials),
      extensions: extensions.prf
        ? PRF_INPUT
        : undefined,
    },
  }) as PublicKeyCredential
  const response = credential.response as AuthenticatorAssertionResponse
  const userHandle = copy(response.userHandle ?? undefined)
  return {
    credential: {
      id: credential.id,
      rawId: toBase64Url(credential.rawId),
      type: 'public-key',
      authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
      response: {
        clientDataJSON: toBase64Url(response.clientDataJSON),
        authenticatorData: toBase64Url(response.authenticatorData),
        signature: toBase64Url(response.signature),
        userHandle: userHandle
          ? toBase64Url(userHandle)
          : undefined,
      },
    },
    userHandle,
    prf: extensions.prf
      ? prfOutput(credential).first
      : undefined,
  }
}

export function localRequest(allowCredentials: CredentialDescriptorJSON[] = []): PasskeyRequest {
  return {
    challenge: toBase64Url(randomBytes(32)),
    allowCredentials,
  }
}
