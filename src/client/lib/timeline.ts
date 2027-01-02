import type { ChatMessage, ServerFrame } from '../../shared/chat.ts'

export interface Timeline {
  messages: ChatMessage[]
  more: boolean
  rev: number
}

const LONG = 200
const KEPT = 100

type Hello = Extract<ServerFrame, { t: 'hello' }>
type History = Extract<ServerFrame, { t: 'history' }>

function merge(current: ChatMessage[], changed: ChatMessage[]): ChatMessage[] {
  const first = current[0]?.seq
  const bySeq = new Map(current.map(message => [message.seq, message]))
  for (const message of changed) {
    if (first === undefined || message.seq >= first)
      bySeq.set(message.seq, message)
  }
  return [
    ...bySeq.values(),
  ].sort((a, b) => a.seq - b.seq)
}

export function applyHello(timeline: Timeline | undefined, hello: Hello): Timeline {
  if (!timeline || hello.reset)
    return { messages: hello.messages, more: hello.more, rev: hello.rev }
  return {
    messages: merge(timeline.messages, hello.messages),
    more: timeline.more,
    rev: hello.rev,
  }
}

export function applyMessage(timeline: Timeline, message: ChatMessage): Timeline {
  return {
    messages: merge(timeline.messages, [message]),
    more: timeline.more,
    rev: Math.max(timeline.rev, message.rev),
  }
}

export function applyHistory(timeline: Timeline, history: History): Timeline {
  if (history.before !== timeline.messages[0]?.seq)
    return timeline
  return {
    messages: [
      ...history.messages,
      ...timeline.messages,
    ],
    more: history.more,
    rev: timeline.rev,
  }
}

export function isLong(timeline: Timeline): boolean {
  return timeline.messages.length > LONG
}

export function latestOf(timeline: Timeline): Timeline {
  return {
    messages: timeline.messages.slice(-KEPT),
    more: timeline.more || timeline.messages.length > KEPT,
    rev: timeline.rev,
  }
}

export function unreadAfter(timeline: Timeline, readSeq: number, userId: string): number {
  return timeline.messages.filter(message => message.seq > readSeq && message.sender !== userId && !message.deleted).length
}
