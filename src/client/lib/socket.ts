import type { ClientFrame, CloseReason, EndReason, ServerFrame } from '../../shared/chat.ts'
import { CLOSE_CODES, SOCKET_PING, SOCKET_PONG } from '../../shared/chat.ts'

export type ConnectionState = 'connecting' | 'open' | 'waiting' | 'replaced' | 'ended'

export interface ChatConnection {
  send: (frame: ClientFrame) => boolean
  reconnect: () => void
  close: () => void
}

const PING_INTERVAL = 25_000
const PONG_TIMEOUT = 10_000
const ANSWER_TIMEOUT = 20_000
const HELLO_TIMEOUT = 90_000
const RETRY_DELAYS = [500, 1000, 2000, 5000, 10_000, 30_000]
const PAUSE = 20_000

function reasonOf(code: number): CloseReason | undefined {
  return (Object.keys(CLOSE_CODES) as CloseReason[]).find(reason => CLOSE_CODES[reason] === code)
}

export function openConnection(handlers: {
  roomId: string
  member: string
  rev: () => number
  onFrame: (frame: ServerFrame) => void
  onState: (state: ConnectionState) => void
  onEnded: (reason: EndReason) => void
}): ChatConnection {
  let socket: WebSocket | undefined
  let ready = false
  let stopped = false
  let attempts = 0
  let stalls = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let pingTimer: ReturnType<typeof setInterval> | undefined
  let pongTimer: ReturnType<typeof setTimeout> | undefined
  let answerTimer: ReturnType<typeof setTimeout> | undefined

  function release() {
    clearTimeout(retryTimer)
    clearInterval(pingTimer)
    clearTimeout(pongTimer)
    clearTimeout(answerTimer)
    retryTimer = pingTimer = pongTimer = answerTimer = undefined
    ready = false
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = null
      socket.close()
      socket = undefined
    }
  }

  function lost(reason?: CloseReason) {
    release()
    if (stopped)
      return
    if (reason && reason !== 'slow_down') {
      stopped = true
      handlers.onState(reason === 'replaced'
        ? 'replaced'
        : 'ended')
      if (reason !== 'replaced')
        handlers.onEnded(reason)
      return
    }
    const delay = reason
      ? PAUSE
      : RETRY_DELAYS[Math.min(attempts, RETRY_DELAYS.length - 1)]!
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

  function expectAnswer(within = ANSWER_TIMEOUT) {
    answerTimer ??= setTimeout(() => {
      answerTimer = undefined
      if (socket?.bufferedAmount) {
        expectAnswer()
        return
      }
      if (!ready)
        stalls++
      lost()
    }, within)
  }

  function answered() {
    clearTimeout(answerTimer)
    answerTimer = undefined
  }

  function connect() {
    release()
    if (stopped)
      return
    handlers.onState('connecting')
    const rev = stalls > 0
      ? 0
      : handlers.rev()
    const url = new URL('/api/room/socket', location.href)
    url.protocol = location.protocol === 'https:'
      ? 'wss:'
      : 'ws:'
    url.searchParams.set('room', handlers.roomId)
    url.searchParams.set('member', handlers.member)
    if (rev > 0)
      url.searchParams.set('rev', String(rev))
    const current = new WebSocket(url)
    socket = current
    expectAnswer()
    current.onopen = () => {
      answered()
      expectAnswer(HELLO_TIMEOUT * 2 ** Math.min(stalls, 3))
    }
    current.onclose = event => lost(reasonOf(event.code))
    current.onmessage = (event) => {
      if (typeof event.data !== 'string')
        return
      if (event.data === SOCKET_PONG) {
        clearTimeout(pongTimer)
        pongTimer = undefined
        return
      }
      answered()
      let frame: ServerFrame
      try {
        frame = JSON.parse(event.data) as ServerFrame
      }
      catch {
        return
      }
      if (frame.t === 'closed') {
        lost(frame.reason)
        return
      }
      if (frame.t === 'hello') {
        ready = true
        attempts = 0
        stalls = 0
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
      if (frame.t === 'send')
        expectAnswer()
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
