export function installSoftAuthenticator(): void {
  type Json = Record<string, any>

  const bridge = (request: Json): Promise<Json> => (globalThis as Json).__softAuthenticator(request)

  const encode = (value: BufferSource): string => {
    const bytes = value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    let binary = ''
    for (const byte of bytes)
      binary += String.fromCharCode(byte)
    return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  }

  const decode = (text: string): ArrayBuffer => {
    const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++)
      bytes[i] = binary.charCodeAt(i)
    return bytes.buffer
  }

  const descriptorsIn = (list: PublicKeyCredentialDescriptor[] | undefined): Json[] | undefined =>
    list?.map(descriptor => ({
      ...descriptor,
      id: encode(descriptor.id),
    }))

  const prfValuesIn = (values: AuthenticationExtensionsPRFValues): Json => ({
    first: encode(values.first),
    ...(values.second
      ? {
          second: encode(values.second),
        }
      : {}),
  })

  const extensionsIn = (extensions: AuthenticationExtensionsClientInputs | undefined): Json | undefined => {
    if (!extensions)
      return undefined
    const result: Json = { ...extensions }
    if (extensions.prf) {
      result.prf = {
        ...(extensions.prf.eval
          ? {
              eval: prfValuesIn(extensions.prf.eval),
            }
          : {}),
        ...(extensions.prf.evalByCredential
          ? {
              evalByCredential: Object.fromEntries(
                Object.entries(extensions.prf.evalByCredential).map(([id, values]) => [
                  id,
                  prfValuesIn(values),
                ]),
              ),
            }
          : {}),
      }
    }
    return result
  }

  const extensionsOut = (extensions: Json): Json => {
    const result: Json = { ...extensions }
    const results = extensions.prf?.results
    if (results) {
      result.prf = {
        ...extensions.prf,
        results: {
          first: decode(results.first),
          ...(results.second
            ? {
                second: decode(results.second),
              }
            : {}),
        },
      }
    }
    return result
  }

  const define = <T extends object>(target: T, properties: Json): T => {
    for (const [key, value] of Object.entries(properties))
      Object.defineProperty(target, key, { value, enumerable: true, configurable: true })
    return target
  }

  const call = async (op: 'create' | 'get', options: Json): Promise<Json> => {
    const reply = await bridge({ op, options })
    if (!reply.ok)
      throw new DOMException(reply.message, reply.name)
    return reply.value
  }

  const credentialFrom = (json: Json, response: AuthenticatorResponse): PublicKeyCredential =>
    define(Object.create(PublicKeyCredential.prototype) as PublicKeyCredential, {
      id: json.id,
      rawId: decode(json.rawId),
      type: 'public-key',
      authenticatorAttachment: json.authenticatorAttachment ?? null,
      response,
      getClientExtensionResults: () => extensionsOut(json.clientExtensionResults),
      toJSON: () => structuredClone(json),
    })

  const create = async (publicKey: PublicKeyCredentialCreationOptions): Promise<PublicKeyCredential> => {
    const json = await call('create', {
      ...publicKey,
      challenge: encode(publicKey.challenge),
      user: {
        ...publicKey.user,
        id: encode(publicKey.user.id),
      },
      excludeCredentials: descriptorsIn(publicKey.excludeCredentials),
      extensions: extensionsIn(publicKey.extensions),
    })
    const response = define(Object.create(AuthenticatorAttestationResponse.prototype) as AuthenticatorAttestationResponse, {
      clientDataJSON: decode(json.response.clientDataJSON),
      attestationObject: decode(json.response.attestationObject),
      getAuthenticatorData: () => decode(json.response.authenticatorData),
      getPublicKey: () => decode(json.response.publicKey),
      getPublicKeyAlgorithm: () => json.response.publicKeyAlgorithm,
      getTransports: () => [...json.response.transports],
    })
    return credentialFrom(json, response)
  }

  const get = async (publicKey: PublicKeyCredentialRequestOptions): Promise<PublicKeyCredential> => {
    const json = await call('get', {
      ...publicKey,
      challenge: encode(publicKey.challenge),
      allowCredentials: descriptorsIn(publicKey.allowCredentials),
      extensions: extensionsIn(publicKey.extensions),
    })
    const response = define(Object.create(AuthenticatorAssertionResponse.prototype) as AuthenticatorAssertionResponse, {
      clientDataJSON: decode(json.response.clientDataJSON),
      authenticatorData: decode(json.response.authenticatorData),
      signature: decode(json.response.signature),
      userHandle: json.response.userHandle
        ? decode(json.response.userHandle)
        : null,
    })
    return credentialFrom(json, response)
  }

  const container = navigator.credentials
  const nativeCreate = container.create.bind(container)
  const nativeGet = container.get.bind(container)
  container.create = options => options?.publicKey
    ? create(options.publicKey)
    : nativeCreate(options)
  container.get = options => options?.publicKey
    ? get(options.publicKey)
    : nativeGet(options)

  define(PublicKeyCredential, {
    signalUnknownCredential: async (options: { rpId: string, credentialId: string }): Promise<void> => {
      await bridge({ op: 'signal', rpId: options.rpId, credentialId: options.credentialId })
    },
    signalAllAcceptedCredentials: async (options: { rpId: string, userId: string, allAcceptedCredentialIds: string[] }): Promise<void> => {
      await bridge({ op: 'accept', ...options })
    },
    signalCurrentUserDetails: async (options: { rpId: string, userId: string, name: string, displayName: string }): Promise<void> => {
      await bridge({ op: 'describe', ...options })
    },
  })
  PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = async () => true
  PublicKeyCredential.isConditionalMediationAvailable = async () => false
}
