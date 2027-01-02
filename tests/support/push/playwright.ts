import type { BrowserContext, CDPSession, Page, Worker } from '@playwright/test'
import type { AddressInfo } from 'node:net'
import { Buffer } from 'node:buffer'
import { createServer } from 'node:http'
import { SoftPushService } from './core.ts'
import { dispatchPush, installSoftNotifications, installSoftPush, pressNotification } from './page.ts'

export interface PushOptions {
  answer?: NotificationPermission
  locale?: string
}

export interface ShownNotification {
  id: number
  title: string
  options: NotificationOptions
}

type BridgeRequest =
  | { op: 'subscribe', key: number[] }
  | { op: 'get' | 'unsubscribe' | 'shown' }
  | { op: 'close', id: number }
  | { op: 'badge', count: number }

interface ServiceWorkerState {
  shown: ShownNotification[]
  badge: number | undefined
}

export class PushServer {
  readonly service: SoftPushService
  readonly devices = new Map<string, PushDevice>()
  readonly close: () => Promise<void>

  constructor(service: SoftPushService, close: () => Promise<void>) {
    this.service = service
    this.close = close
    service.onReceived = (endpoint, push) => void this.devices.get(endpoint)?.receive(push.text)
  }
}

export async function startPushServer(): Promise<PushServer> {
  let service: SoftPushService | undefined
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request)
      chunks.push(chunk as Buffer)
    const reply = await service!.handle(new Request(`http://${request.headers.host}${request.url}`, {
      method: request.method,
      headers: request.headers as Record<string, string>,
      body: Buffer.concat(chunks),
    }))
    response.writeHead(reply.status).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  service = new SoftPushService(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  return new PushServer(service, () => new Promise(resolve => server.close(() => resolve())))
}

export class PushDevice {
  readonly #context: BrowserContext
  readonly #server: PushServer
  readonly #languages: string[]
  #endpoint: string | undefined
  #subscription: Awaited<ReturnType<SoftPushService['subscribe']>> | undefined
  #worker: Worker | undefined
  #ready: Promise<void> | undefined
  #session: Promise<CDPSession> | undefined
  #registration: { registrationId: string, origin: string } | undefined
  #queue = Promise.resolve()

  constructor(context: BrowserContext, server: PushServer, options: PushOptions) {
    this.#context = context
    this.#server = server
    this.#languages = [options.locale ?? 'en-US']
  }

  get endpoint(): string | undefined {
    return this.#endpoint
  }

  async attach(answer: NotificationPermission): Promise<void> {
    this.#context.on('serviceworker', (worker) => {
      this.#worker = worker
      this.#ready = worker.evaluate(installSoftNotifications, this.#languages)
    })
    this.#context.on('page', page => void this.#watch(page))
    await this.#context.exposeBinding('__softPush', (_, request: BridgeRequest) => this.#answer(request))
    await this.#context.addInitScript(installSoftPush, answer)
  }

  async shown(): Promise<ShownNotification[]> {
    return (await this.#state())?.shown ?? []
  }

  async texts(): Promise<string[]> {
    return (await this.shown()).map(({ title, options }) => `${title} | ${options.body}`)
  }

  async badge(): Promise<number | undefined> {
    return (await this.#state())?.badge
  }

  async propose(notification: object): Promise<void> {
    await this.#ready
    await this.#worker!.evaluate(dispatchPush, notification)
  }

  async blockKeyStore(): Promise<void> {
    await this.#ready
    await this.#worker!.evaluate(() => {
      IDBFactory.prototype.open = () => ({}) as IDBOpenDBRequest
    })
  }

  async press(): Promise<string[]> {
    await this.#ready
    return await this.#worker!.evaluate(pressNotification)
  }

  receive(text: string): Promise<void> {
    return this.#queue = this.#queue.then(async () => {
      const session = await this.#session
      await this.#ready
      if (!session || !this.#registration)
        throw new Error('The service worker of this device is not known')
      await session.send('ServiceWorker.deliverPushMessage', { ...this.#registration, data: text })
    })
  }

  #watch(page: Page): void {
    this.#session ??= this.#context.newCDPSession(page).then(async (session) => {
      session.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
        for (const { registrationId, scopeURL, isDeleted } of registrations) {
          if (!isDeleted)
            this.#registration = { registrationId, origin: new URL(scopeURL).origin }
        }
      })
      await session.send('ServiceWorker.enable')
      return session
    })
  }

  async #state(): Promise<ServiceWorkerState | undefined> {
    await this.#ready
    return await this.#worker?.evaluate(() => {
      const { shown, badge } = globalThis as unknown as ServiceWorkerState
      return { shown, badge }
    })
  }

  async #answer(request: BridgeRequest): Promise<unknown> {
    switch (request.op) {
      case 'get':
        return this.#subscription ?? null
      case 'subscribe':
        this.#subscription ??= await this.#server.service.subscribe(Buffer.from(request.key).toString('base64url'))
        this.#endpoint = this.#subscription.endpoint
        this.#server.devices.set(this.#endpoint, this)
        return this.#subscription
      case 'unsubscribe':
        if (this.#subscription)
          this.#server.service.unsubscribe(this.#subscription.endpoint)
        this.#subscription = undefined
        return true
      case 'shown':
        return await this.shown()
      case 'close':
        await this.#worker?.evaluate((id) => {
          const scope = globalThis as unknown as ServiceWorkerState
          scope.shown = scope.shown.filter(item => item.id !== id)
        }, request.id)
        return
      case 'badge':
        await this.#worker?.evaluate((count) => {
          (globalThis as unknown as ServiceWorkerState).badge = count
        }, request.count)
    }
  }
}

export async function attachPush(context: BrowserContext, server: PushServer, options: PushOptions = {}): Promise<PushDevice> {
  const device = new PushDevice(context, server, options)
  await device.attach(options.answer ?? 'granted')
  return device
}
