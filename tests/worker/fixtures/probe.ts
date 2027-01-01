import { DurableObject } from 'cloudflare:workers'

export class Probe extends DurableObject {
  override fetch(): Response {
    const pair = new WebSocketPair()
    this.ctx.acceptWebSocket(pair[1])
    return new Response(null, { status: 101, webSocket: pair[0] })
  }

  override webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    const count = (this.ctx.storage.kv.get<number>('messages') ?? 0) + 1
    this.ctx.storage.kv.put('messages', count)
    socket.send(`${count}:${String(message)}`)
  }

  override alarm(): void {
    this.ctx.storage.kv.put('alarm_fired_at', Date.now())
    for (const socket of this.ctx.getWebSockets())
      socket.send('alarm')
  }

  async schedule(at: number): Promise<void> {
    await this.ctx.storage.setAlarm(at)
  }

  async scheduledAt(): Promise<number | null> {
    return await this.ctx.storage.getAlarm()
  }

  alarmFiredAt(): number | undefined {
    return this.ctx.storage.kv.get<number>('alarm_fired_at')
  }

  now(): number {
    return Date.now()
  }
}
