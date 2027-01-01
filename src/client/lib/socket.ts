import type { ClientFrame, ServerFrame } from '../../shared/chat.ts'
import { CLOSE_NOT_ENTERED, CLOSE_REPLACED, SOCKET_PING, SOCKET_PONG } from '../../shared/chat.ts'

export type ConnectionState = 'connecting' | 'open' | 'waiting' | 'replaced' | 'ended'

export interface ChatConnection {
  send: (frame: ClientFrame) => boolean
  reconnect: () => void
  close: () => void
}

const PING_INTERVAL = 25_000
const PONG_TIMEOUT = 10_000
const RETRY_DELAYS = [500, 1000, 2000, 5000, 10_000, 30_000]

export function openConnection(handlers: {
  rev: () => number
  onFrame: (frame: ServerFrame) => void
  onState: (state: ConnectionState) => void
}): ChatConnection {
  let socket: WebSocket | undefined
  let ready = false
  let stopped = false
  let attempts = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let pingTimer: ReturnType<typeof setInterval> | undefined
  let pongTimer: ReturnType<typeof setTimeout> | undefined

  function release() {
    clearTimeout(retryTimer)
    clearInterval(pingTimer)
    clearTimeout(pongTimer)
    retryTimer = pingTimer = pongTimer = undefined
    ready = false
    if (socket) {
      socket.onmessage = socket.onclose = socket.onerror = null
      socket.close()
      socket = undefined
    }
  }

  function lost(code?: number) {
    release()
    if (stopped)
      return
    if (code === CLOSE_NOT_ENTERED || code === CLOSE_REPLACED) {
      stopped = true
      handlers.onState(code === CLOSE_NOT_ENTERED
        ? 'ended'
        : 'replaced')
      return
    }
    const delay = RETRY_DELAYS[Math.min(attempts, RETRY_DELAYS.length - 1)]!
    attempts++
    handlers.onState('waiting')
    retryTimer = setTimeout(connect, delay * (0.75 + Math.random() / 2))
  }

  function ping() {
    if (!socket || socket.readyState !== WebSocket.OPEN || pongTimer)
      return
    socket.send(SOCKET_PING)
    pongTimer = setTimeout(lost, PONG_TIMEOUT)
  }

  function connect() {
    release()
    if (stopped)
      return
    handlers.onState('connecting')
    const rev = handlers.rev()
    const url = new URL('/api/room/socket', location.href)
    url.protocol = location.protocol === 'https:'
      ? 'wss:'
      : 'ws:'
    if (rev > 0)
      url.searchParams.set('rev', String(rev))
    const current = new WebSocket(url)
    socket = current
    current.onclose = event => lost(event.code)
    current.onmessage = (event) => {
      if (typeof event.data !== 'string')
        return
      if (event.data === SOCKET_PONG) {
        clearTimeout(pongTimer)
        pongTimer = undefined
        return
      }
      let frame: ServerFrame
      try {
        frame = JSON.parse(event.data) as ServerFrame
      }
      catch {
        return
      }
      if (frame.t === 'closed') {
        lost(frame.reason === 'replaced'
          ? CLOSE_REPLACED
          : CLOSE_NOT_ENTERED)
        return
      }
      if (frame.t === 'hello') {
        ready = true
        attempts = 0
        pingTimer ??= setInterval(ping, PING_INTERVAL)
        handlers.onState('open')
      }
      handlers.onFrame(frame)
    }
  }

  function wake() {
    if (stopped || document.visibilityState !== 'visible')
      return
    if (retryTimer)
      connect()
    else
      ping()
  }

  document.addEventListener('visibilitychange', wake)
  window.addEventListener('online', wake)
  connect()

  return {
    send(frame) {
      if (!ready || !socket || socket.readyState !== WebSocket.OPEN)
        return false
      socket.send(JSON.stringify(frame))
      return true
    },
    reconnect() {
      stopped = false
      attempts = 0
      connect()
    },
    close() {
      stopped = true
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', wake)
      release()
    },
  }
}
