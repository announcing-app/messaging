import type { ChatMessage, ServerFrame } from '../../src/shared/chat.ts'
import { describe, expect, it } from 'vitest'
import { applyHello, applyHistory, applyMessage, isLong, latestOf, unreadAfter } from '../../src/client/lib/timeline.ts'

function message(seq: number, rev = seq, sender = 'a'): ChatMessage {
  return {
    seq,
    id: `id${seq}`,
    sender,
    kind: 'text',
    body: `body${rev}`,
    target: null,
    reactions: [],
    sentAt: seq,
    rev,
    deleted: null,
  }
}

function hello(input: { rev: number, reset: boolean, messages: ChatMessage[], more?: boolean }): Extract<ServerFrame, { t: 'hello' }> {
  return {
    t: 'hello',
    build: 'test',
    userId: 'me',
    roomName: 'Lunch',
    readSeq: 0,
    unread: 0,
    members: [],
    more: false,
    ...input,
  }
}

const seqs = (messages: ChatMessage[]) => messages.map(item => item.seq)

describe('the timeline', () => {
  it('starts from the page the room greets with', () => {
    const timeline = applyHello(undefined, hello({
      rev: 9,
      reset: true,
      messages: [
        message(8),
        message(9),
      ],
      more: true,
    }))
    expect(timeline).toEqual({
      messages: [
        message(8),
        message(9),
      ],
      more: true,
      rev: 9,
    })
  })

  it('adds what changed while away, and keeps what it had', () => {
    const start = applyHello(undefined, hello({
      rev: 9,
      reset: true,
      messages: [
        message(8),
        message(9),
      ],
      more: true,
    }))
    const back = applyHello(start, hello({
      rev: 12,
      reset: false,
      messages: [
        message(3, 12),
        message(9, 11),
        message(10),
      ],
    }))
    expect(seqs(back.messages)).toEqual([8, 9, 10])
    expect(back.messages[1]!.rev).toBe(11)
    expect(back).toMatchObject({ more: true, rev: 12 })
  })

  it('starts over when the room says so', () => {
    const start = applyHello(undefined, hello({
      rev: 9,
      reset: true,
      messages: [
        message(8),
        message(9),
      ],
    }))
    const back = applyHello(start, hello({
      rev: 400,
      reset: true,
      messages: [
        message(399),
        message(400),
      ],
      more: true,
    }))
    expect(seqs(back.messages)).toEqual([399, 400])
    expect(back.more).toBe(true)
  })

  it('appends a new message, replaces a repeated one, and never goes back in revision', () => {
    let timeline = applyHello(undefined, hello({
      rev: 2,
      reset: true,
      messages: [
        message(1),
        message(2),
      ],
    }))
    timeline = applyMessage(timeline, message(3))
    timeline = applyMessage(timeline, message(3))
    timeline = applyMessage(timeline, message(2, 2))
    expect(seqs(timeline.messages)).toEqual([1, 2, 3])
    expect(timeline.rev).toBe(3)
  })

  it('puts an older page in front, once', () => {
    const start = applyHello(undefined, hello({
      rev: 9,
      reset: true,
      messages: [
        message(8),
        message(9),
      ],
      more: true,
    }))
    const page: Extract<ServerFrame, { t: 'history' }> = {
      t: 'history',
      before: 8,
      messages: [
        message(6),
        message(7),
      ],
      more: false,
    }
    const older = applyHistory(start, page)
    expect(seqs(older.messages)).toEqual([6, 7, 8, 9])
    expect(older.more).toBe(false)
    expect(applyHistory(older, page)).toBe(older)
  })

  it('is cut to its latest part when it is long, and loads the rest again from there', () => {
    const page = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => message(from + index))
    const full = applyHello(undefined, hello({
      rev: 200,
      reset: true,
      messages: page(1, 200),
    }))
    expect(isLong(full)).toBe(false)
    const long = applyMessage(full, message(201))
    expect(isLong(long)).toBe(true)
    const short = latestOf(long)
    expect(seqs(short.messages)).toEqual(seqs(page(102, 201)))
    expect(short).toMatchObject({ more: true, rev: 201 })
    const older = applyHistory(short, {
      t: 'history',
      before: 102,
      messages: page(52, 101),
      more: true,
    })
    expect(seqs(older.messages)).toEqual(seqs(page(52, 201)))
    expect(applyMessage(short, message(7, 202)).messages).toEqual(short.messages)
  })

  it('counts what others wrote after the read position', () => {
    const timeline = applyHello(undefined, hello({
      rev: 4,
      reset: true,
      messages: [
        message(1, 1, 'me'),
        message(2),
        message(3, 3, 'me'),
        {
          ...message(4),
          deleted: 'sender',
          body: null,
        },
        message(5),
      ],
    }))
    expect(unreadAfter(timeline, 0, 'me')).toBe(2)
    expect(unreadAfter(timeline, 2, 'me')).toBe(1)
    expect(unreadAfter(timeline, 5, 'me')).toBe(0)
  })
})
