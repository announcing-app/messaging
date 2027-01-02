const ECDH = { name: 'ECDH', namedCurve: 'P-256' }
const HEADER_LENGTH = 86
const BODY_LIMIT = 4096
const DAY = 24 * 60 * 60
const MAX_TTL = 28 * DAY

export interface ReceivedPush {
  text: string
  size: number
  ttl: number
  topic: string | null
  urgency: string | null
  subject: string
}

export interface PushAnswer {
  status: number
  headers?: Record<string, string>
}

export interface SoftSubscription {
  endpoint: string
  p256dh: string
  auth: string
}

interface Device extends SoftSubscription {
  privateKey: CryptoKey
  applicationServerKey: string
  answers: PushAnswer[]
  received: ReceivedPush[]
}

function encode(data: ArrayBuffer | Uint8Array): string {
  let binary = ''
  for (const byte of new Uint8Array(data))
    binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

function decode(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}

function ascii(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(text, character => character.charCodeAt(0))
}

async function expand(material: ArrayBuffer, salt: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, bits: number): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', material, 'HKDF', false, ['deriveBits'])
  return await crypto.subtle.deriveBits({
    name: 'HKDF',
    hash: 'SHA-256',
    salt,
    info,
  }, key, bits)
}

async function decrypt(device: Device, body: Uint8Array<ArrayBuffer>): Promise<string> {
  const salt = body.slice(0, 16)
  const recordSize = new DataView(body.buffer).getUint32(16)
  if (body[20] !== 65 || recordSize < body.length - HEADER_LENGTH)
    throw new Error('The header of the message is malformed')
  const sender = body.slice(21, HEADER_LENGTH)
  const publicKey = await crypto.subtle.importKey('raw', sender, ECDH, false, [])
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey } as never, device.privateKey, 256)
  const receiver = decode(device.p256dh)
  const info = new Uint8Array(14 + 65 + 65)
  info.set(ascii('WebPush: info\0'))
  info.set(receiver, 14)
  info.set(sender, 79)
  const material = await expand(shared, decode(device.auth), info, 256)
  const content = await crypto.subtle.importKey('raw', await expand(material, salt, ascii('Content-Encoding: aes128gcm\0'), 128), 'AES-GCM', false, ['decrypt'])
  const iv = await expand(material, salt, ascii('Content-Encoding: nonce\0'), 96)
  const padded = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, content, body.slice(HEADER_LENGTH)))
  const end = padded.findLastIndex(byte => byte !== 0)
  if (padded[end] !== 2)
    throw new Error('The message is not its own last record')
  return new TextDecoder('utf-8', { fatal: true }).decode(padded.subarray(0, end))
}

export class SoftPushService {
  readonly problems: string[] = []
  readonly #origin: string
  readonly #devices = new Map<string, Device>()
  onReceived: (endpoint: string, push: ReceivedPush) => void = () => {}

  constructor(origin = 'https://fcm.googleapis.com') {
    this.#origin = origin
  }

  async subscribe(applicationServerKey: string): Promise<SoftSubscription> {
    const pair = await crypto.subtle.generateKey(ECDH, true, ['deriveBits']) as CryptoKeyPair
    const subscription: SoftSubscription = {
      endpoint: `${this.#origin}/push/${encode(crypto.getRandomValues(new Uint8Array(24)))}`,
      p256dh: encode(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer),
      auth: encode(crypto.getRandomValues(new Uint8Array(16))),
    }
    this.#devices.set(subscription.endpoint, {
      ...subscription,
      privateKey: pair.privateKey,
      applicationServerKey,
      answers: [],
      received: [],
    })
    return subscription
  }

  unsubscribe(endpoint: string): void {
    this.#devices.delete(endpoint)
  }

  answer(endpoint: string, ...answers: PushAnswer[]): void {
    this.#device(endpoint).answers.push(...answers)
  }

  planned(endpoint: string): number {
    return this.#device(endpoint).answers.length
  }

  received(endpoint: string): ReceivedPush[] {
    return this.#device(endpoint).received
  }

  async handle(request: Request): Promise<Response> {
    const device = this.#devices.get(request.url)
    if (!device)
      return new Response(null, { status: 410 })
    try {
      const push = await this.#accept(device, request)
      const answer = device.answers.shift() ?? { status: 201 }
      if (answer.status === 201) {
        device.received.push(push)
        this.onReceived(device.endpoint, push)
      }
      return new Response(null, answer)
    }
    catch (error) {
      this.problems.push(String(error))
      return new Response(null, { status: 400 })
    }
  }

  async #accept(device: Device, request: Request): Promise<ReceivedPush> {
    const { headers } = request
    if (request.method !== 'POST' || headers.get('Content-Encoding') !== 'aes128gcm')
      throw new Error('Not an encrypted push message')
    const ttl = headers.get('TTL')
    if (!ttl || !/^\d+$/.test(ttl))
      throw new Error('The TTL header is missing')
    if (Number(ttl) > MAX_TTL)
      throw new Error('The TTL is longer than four weeks')
    const topic = headers.get('Topic')
    if (topic !== null && !/^[\w-]{1,32}$/.test(topic))
      throw new Error('The topic is malformed')
    const subject = await this.#authorize(device, headers.get('Authorization') ?? '')
    const body = new Uint8Array(await request.arrayBuffer())
    if (body.length > BODY_LIMIT)
      throw new Error('The message is too large')
    return {
      text: await decrypt(device, body),
      size: body.length,
      ttl: Number(ttl),
      topic,
      urgency: headers.get('Urgency'),
      subject,
    }
  }

  async #authorize(device: Device, authorization: string): Promise<string> {
    const [, token = '', publicKey] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(authorization) ?? []
    if (publicKey !== device.applicationServerKey)
      throw new Error('The key is not the one this device subscribed with')
    const [header = '', claims = '', signature = ''] = token.split('.')
    const key = await crypto.subtle.importKey('raw', decode(publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, decode(signature), ascii(`${header}.${claims}`)))
      throw new Error('The signature is not valid')
    const { typ, alg } = JSON.parse(new TextDecoder().decode(decode(header))) as Record<string, unknown>
    const { aud, exp, sub } = JSON.parse(new TextDecoder().decode(decode(claims))) as Record<string, unknown>
    if (typ !== 'JWT' || alg !== 'ES256' || aud !== this.#origin)
      throw new Error('The token is for something else')
    const now = Date.now() / 1000
    if (typeof exp !== 'number' || exp <= now || exp > now + DAY)
      throw new Error('The token has expired or lasts too long')
    if (typeof sub !== 'string' || !/^(?:https:\/\/|mailto:)\S+$/.test(sub))
      throw new Error('The token has no contact')
    return sub
  }

  #device(endpoint: string): Device {
    const device = this.#devices.get(endpoint)
    if (!device)
      throw new Error(`Nothing is subscribed at ${endpoint}`)
    return device
  }
}
