import type { Probe } from './fixtures/probe.ts'
import { evictDurableObject, runDurableObjectAlarm } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'

const probes = env.PROBE

function nextMessage(socket: WebSocket): Promise<string> {
  return new Promise((resolve) => {
    socket.addEventListener('message', event => resolve(String(event.data)), { once: true })
  })
}

async function connect(stub: DurableObjectStub<Probe>): Promise<WebSocket> {
  const response = await stub.fetch('http://probe/', {
    headers: { Upgrade: 'websocket' },
  })
  expect(response.status).toBe(101)
  const socket = response.webSocket!
  socket.accept()
  return socket
}

describe('workers runtime under test', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs a scheduled alarm on demand', async () => {
    const stub = probes.getByName('alarm')
    expect(await runDurableObjectAlarm(stub)).toBe(false)
    const at = Date.now() + 30 * 24 * 60 * 60 * 1000
    await stub.schedule(at)
    expect(await stub.scheduledAt()).toBe(at)
    expect(await runDurableObjectAlarm(stub)).toBe(true)
    expect(await stub.alarmFiredAt()).toBeTypeOf('number')
    expect(await stub.scheduledAt()).toBeNull()
  })

  it('lets a test set the clock a durable object sees', async () => {
    const stub = probes.getByName('clock')
    const future = Date.UTC(2030, 0, 1)
    vi.useFakeTimers({
      now: future,
      toFake: ['Date'],
    })
    expect(await stub.now()).toBe(future)
    await stub.schedule(future + 1000)
    await runDurableObjectAlarm(stub)
    expect(await stub.alarmFiredAt()).toBe(future)
  })

  it('exchanges WebSocket messages across hibernation', async () => {
    const stub = probes.getByName('socket')
    const socket = await connect(stub)

    socket.send('one')
    expect(await nextMessage(socket)).toBe('1:one')

    await evictDurableObject(stub)
    socket.send('two')
    expect(await nextMessage(socket)).toBe('2:two')

    socket.close()
  })

  it('pushes to connected sockets from an alarm', async () => {
    const stub = probes.getByName('push')
    const socket = await connect(stub)
    await stub.schedule(Date.now() + 60_000)
    const pushed = nextMessage(socket)
    await runDurableObjectAlarm(stub)
    expect(await pushed).toBe('alarm')
    socket.close()
  })
})
