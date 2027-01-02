import type { ApiErrorBody, AuthOptionsResponse } from '../../src/shared/api.ts'
import { runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { insertMessage } from '../../src/worker/room/chat.ts'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import {
  addMember,
  admin,
  adminState,
  Browser,
  connect,
  enter,
  invite,
  join,
  messageId,
  openRoom,
  roomOrigin,
  SEALED_NAME,
  sealedBody,
  setPassphrase,
  upgrade,
} from './support/client.ts'

async function room() {
  const owner = new Browser()
  const authenticator = new SoftAuthenticator()
  const { roomId } = await openRoom(owner, authenticator)
  expect((await setPassphrase(owner, roomId)).status).toBe(200)
  const ownerId = (await adminState(owner, roomId)).body.userId
  return {
    owner,
    authenticator,
    roomId,
    ownerId,
  }
}

describe('connecting', () => {
  it('greets a member with who they are, the members and no messages yet', async () => {
    const { owner, roomId, ownerId } = await room()
    const socket = await connect(owner, roomId)
    expect(await socket.expect('hello')).toEqual({
      t: 'hello',
      build: 'test',
      userId: ownerId,
      roomName: 'Test room',
      rev: 0,
      reset: true,
      messages: [],
      more: false,
      readSeq: 0,
      unread: 0,
      members: [
        {
          userId: ownerId,
          name: SEALED_NAME,
          displayName: null,
          icon: null,
          admin: true,
          status: 'active',
        },
      ],
    })
    socket.close()
  })

  it('turns away a visitor, another site, and a plain request', async () => {
    const { owner, roomId } = await room()
    const visitor = await connect(new Browser(), roomId)
    expect(await visitor.expect('closed')).toEqual({ t: 'closed', reason: 'not_entered' })
    expect(await visitor.closed).toBe(4401)

    const crossSite = await upgrade(owner, roomId, { origin: 'http://w3e5r7t9.app.localhost' })
    expect(crossSite.status).toBe(403)
    expect(await crossSite.json()).toEqual({ error: 'bad_origin' })

    const plain = await owner.get<ApiErrorBody>(`${roomOrigin(roomId)}/api/room/socket`)
    expect(plain.status).toBe(400)
    const nowhere = await connect(owner, 'k7m2p9xq')
    expect(await nowhere.expect('closed')).toEqual({ t: 'closed', reason: 'moved' })
    expect(await nowhere.closed).toBe(4421)
    await runInDurableObject(exports.Room.getByName(roomId), (_, state) => {
      expect(state.getWebSockets()).toHaveLength(0)
    })
  })

  it('keeps at most ten sockets for a member', async () => {
    const { owner, roomId } = await room()
    const first = await connect(owner, roomId)
    const rest = []
    for (let i = 0; i < 10; i++)
      rest.push(await connect(owner, roomId))
    await first.expect('hello')
    expect(await first.expect('closed')).toEqual({ t: 'closed', reason: 'replaced' })
    expect(await first.closed).toBe(4409)
    await runInDurableObject(exports.Room.getByName(roomId), (_, state) => {
      expect(state.getWebSockets()).toHaveLength(10)
    })
    for (const socket of rest)
      socket.close()
  })
})

describe('keeping the connection alive', () => {
  it('answers a ping without a frame of its own', async () => {
    const { owner, roomId } = await room()
    const response = await upgrade(owner, roomId)
    const socket = response.webSocket!
    const received: string[] = []
    const ponged = new Promise<void>((resolve) => {
      socket.addEventListener('message', (event) => {
        received.push(String(event.data))
        if (event.data === 'pong')
          resolve()
      })
    })
    socket.accept()
    socket.send('ping')
    await ponged
    expect(received.map(data => data === 'pong'
      ? data
      : (JSON.parse(data) as { t: string }).t)).toEqual(['hello', 'pong'])
    socket.close()
  })
})

describe('sending', () => {
  it('delivers a message to every connected member, in order, with the sender the server knows', async () => {
    const { owner, roomId, ownerId } = await room()
    const member = await addMember(owner, roomId)
    const a = await connect(owner, roomId)
    const b = await connect(member.browser, roomId)
    const phone = await connect(member.browser, roomId)
    for (const socket of [a, b, phone])
      await socket.expect('hello')

    const first = messageId()
    a.send({
      t: 'send',
      id: first,
      body: sealedBody('x'),
      sender: member.userId,
      seq: 99,
      sentAt: 1,
    })
    const received = await b.expect('message')
    expect(received.message).toMatchObject({
      seq: 2,
      id: first,
      sender: ownerId,
      kind: 'text',
      body: sealedBody('x'),
      target: null,
      rev: 2,
      deleted: null,
    })
    expect(Math.abs(received.message.sentAt - Date.now())).toBeLessThan(5000)
    expect(await a.expect('message')).toEqual(received)
    expect(await phone.expect('message')).toEqual(received)

    const second = messageId()
    b.send({
      t: 'send',
      id: second,
      body: sealedBody('y'),
    })
    expect((await a.expect('message')).message).toMatchObject({
      seq: 3,
      id: second,
      sender: member.userId,
      rev: 3,
    })

    await runInDurableObject(exports.Room.getByName(roomId), (_, state) => {
      expect(state.storage.sql.exec(`SELECT id, sender, body FROM messages WHERE kind = 'text' ORDER BY seq`).toArray()).toEqual([
        {
          id: first,
          sender: ownerId,
          body: sealedBody('x'),
        },
        {
          id: second,
          sender: member.userId,
          body: sealedBody('y'),
        },
      ])
    })
    for (const socket of [a, b, phone])
      socket.close()
  })

  it('stores a repeated send once, and refuses the same identifier for other content', async () => {
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    const a = await connect(owner, roomId)
    const b = await connect(member.browser, roomId)
    await a.expect('hello')
    await b.expect('hello')

    const id = messageId()
    a.send({
      t: 'send',
      id,
      body: sealedBody('x'),
    })
    const stored = await a.expect('message')
    await b.expect('message')

    a.send({
      t: 'send',
      id,
      body: sealedBody('x'),
    })
    expect(await a.expect('message')).toEqual(stored)
    a.send({
      t: 'send',
      id,
      body: sealedBody('z'),
    })
    expect(await a.expect('rejected')).toEqual({ t: 'rejected', id, reason: 'duplicate' })
    b.send({
      t: 'send',
      id,
      body: sealedBody('x'),
    })
    expect(await b.expect('rejected')).toEqual({ t: 'rejected', id, reason: 'duplicate' })
    expect(b.pending()).toBe(0)
    await runInDurableObject(exports.Room.getByName(roomId), (_, state) => {
      expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM messages WHERE kind = 'text'`).one().n).toBe(1)
    })
    a.close()
    b.close()
  })

  it('refuses content that is not sealed, and ignores frames it does not understand', async () => {
    const { owner, roomId } = await room()
    const socket = await connect(owner, roomId)
    await socket.expect('hello')
    for (const body of [
      'Hello everyone, this is not encrypted at all!!',
      'short',
      'x'.repeat(90_001),
      7,
      undefined,
    ]) {
      const id = messageId()
      socket.send({ t: 'send', id, body })
      expect(await socket.expect('rejected')).toEqual({ t: 'rejected', id, reason: 'invalid' })
    }
    socket.send({
      t: 'send',
      id: 'short',
      body: sealedBody(),
    })
    socket.send({ t: 'unknown' })
    socket.send('not json')
    socket.send('[]')
    socket.send({ t: 'history', before: 'x' })
    socket.send({ t: 'read', seq: 1.5 })
    const id = messageId()
    socket.send({
      t: 'send',
      id,
      body: sealedBody(),
    })
    expect((await socket.expect('message')).message).toMatchObject({ seq: 1, id })

    const flood = await connect(owner, roomId)
    await flood.expect('hello')
    flood.send('x'.repeat(100_001))
    expect(await flood.closed).toBe(1009)
    socket.close()
  })
})

describe('history', () => {
  it('greets with the latest 50 messages and pages backwards', async () => {
    const { owner, roomId } = await room()
    const writer = await connect(owner, roomId)
    await writer.expect('hello')
    for (let i = 1; i <= 120; i++) {
      writer.send({
        t: 'send',
        id: messageId(),
        body: sealedBody(),
      })
      await writer.expect('message')
    }

    const reader = await connect(owner, roomId)
    const hello = await reader.expect('hello')
    expect(hello.rev).toBe(120)
    expect(hello.reset).toBe(true)
    expect(hello.more).toBe(true)
    expect(hello.messages.map(message => message.seq)).toEqual(Array.from({ length: 50 }, (_, i) => 71 + i))

    reader.send({ t: 'history', before: 71 })
    const older = await reader.expect('history')
    expect(older.before).toBe(71)
    expect(older.more).toBe(true)
    expect(older.messages.map(message => message.seq)).toEqual(Array.from({ length: 50 }, (_, i) => 21 + i))
    reader.send({ t: 'history', before: 21 })
    const oldest = await reader.expect('history')
    expect(oldest.more).toBe(false)
    expect(oldest.messages.map(message => message.seq)).toEqual(Array.from({ length: 20 }, (_, i) => 1 + i))
    reader.send({ t: 'history', before: 1 })
    expect(await reader.expect('history')).toEqual({
      t: 'history',
      before: 1,
      messages: [],
      more: false,
    })
    writer.close()
    reader.close()
  })

  it('brings a returning browser up to date from where it stopped', async () => {
    const { owner, roomId, ownerId } = await room()
    const writer = await connect(owner, roomId)
    await writer.expect('hello')
    for (let i = 1; i <= 5; i++) {
      writer.send({
        t: 'send',
        id: messageId(),
        body: sealedBody(),
      })
      await writer.expect('message')
    }
    const back = await connect(owner, roomId, 3)
    const hello = await back.expect('hello')
    expect(hello).toMatchObject({ rev: 5, reset: false, more: false })
    expect(hello.messages.map(message => message.seq)).toEqual([4, 5])
    back.close()

    const current = await connect(owner, roomId, 5)
    expect(await current.expect('hello')).toMatchObject({ reset: false, messages: [] })
    current.close()

    await runInDurableObject(exports.Room.getByName(roomId), (_, state) => {
      for (let i = 6; i <= 210; i++) {
        insertMessage(state.storage.sql, {
          id: messageId(),
          sender: ownerId,
          kind: 'text',
          body: sealedBody(),
          now: Date.now(),
        })
      }
    })
    const late = await connect(owner, roomId, 5)
    const fresh = await late.expect('hello')
    expect(fresh).toMatchObject({ rev: 210, reset: true, more: true })
    expect(fresh.messages).toHaveLength(50)
    expect(fresh.messages.at(-1)!.seq).toBe(210)
    late.close()
    writer.close()
  })

  it('comes in smaller pages when the messages are long', async () => {
    const { owner, roomId, ownerId } = await room()
    const long = 'm'.repeat(90_000)
    await runInDurableObject(exports.Room.getByName(roomId), (_, state) => {
      for (let i = 1; i <= 20; i++) {
        insertMessage(state.storage.sql, {
          id: messageId(),
          sender: ownerId,
          kind: 'text',
          body: long,
          now: Date.now(),
        })
      }
    })
    const reader = await connect(owner, roomId)
    const hello = await reader.expect('hello')
    expect(hello.messages.map(message => message.seq)).toEqual([18, 19, 20])
    expect(hello.more).toBe(true)
    reader.send({ t: 'history', before: 18 })
    expect(await reader.expect('history')).toMatchObject({
      more: true,
      messages: [
        { seq: 15 },
        { seq: 16 },
        { seq: 17 },
      ],
    })
    const back = await connect(owner, roomId, 2)
    expect(await back.expect('hello')).toMatchObject({ reset: true, more: true })
    reader.close()
    back.close()
  })
})

describe('the read position', () => {
  it('counts what others wrote after it, and is shared by a member\'s devices', async () => {
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    const a = await connect(owner, roomId)
    await a.expect('hello')
    for (let i = 1; i <= 3; i++) {
      a.send({
        t: 'send',
        id: messageId(),
        body: sealedBody(),
      })
      await a.expect('message')
    }

    const phone = await connect(member.browser, roomId)
    const laptop = await connect(member.browser, roomId)
    expect(await phone.expect('hello')).toMatchObject({ readSeq: 1, unread: 3 })
    await laptop.expect('hello')
    phone.send({ t: 'read', seq: 2 })
    expect(await laptop.expect('read')).toEqual({ t: 'read', seq: 2 })
    phone.send({ t: 'read', seq: 1 })
    phone.send({ t: 'read', seq: 500 })
    expect(await laptop.expect('read')).toEqual({ t: 'read', seq: 4 })
    expect(phone.pending()).toBe(0)

    phone.send({
      t: 'send',
      id: messageId(),
      body: sealedBody(),
    })
    await phone.expect('message')
    const again = await connect(member.browser, roomId)
    expect(await again.expect('hello')).toMatchObject({ readSeq: 4, unread: 0 })
    const own = await connect(owner, roomId)
    expect(await own.expect('hello')).toMatchObject({ readSeq: 0, unread: 2 })
    for (const socket of [a, phone, laptop, again, own])
      socket.close()
  })

  it('starts after what was said before a member first joined, and is kept when they are invited again', async () => {
    const { owner, roomId } = await room()
    const say = async () => {
      const socket = await connect(owner, roomId)
      await socket.expect('hello')
      socket.send({
        t: 'send',
        id: messageId(),
        body: sealedBody(),
      })
      await socket.expect('message')
      socket.close()
    }
    await say()
    await say()

    const member = await addMember(owner, roomId)
    const first = await connect(member.browser, roomId)
    expect(await first.expect('hello')).toMatchObject({ readSeq: 3, unread: 0 })
    first.close()
    await say()

    const again = await invite(owner, roomId, member.userId)
    const replacement = new Browser()
    expect((await join(replacement, new SoftAuthenticator(), roomId, again)).status).toBe(200)
    const second = await connect(replacement, roomId)
    expect(await second.expect('hello')).toMatchObject({ readSeq: 3, unread: 2 })
    second.close()
  })
})

describe('deleting', () => {
  async function talk() {
    const { owner, authenticator, roomId, ownerId } = await room()
    const member = await addMember(owner, roomId)
    const a = await connect(owner, roomId)
    const b = await connect(member.browser, roomId)
    await a.expect('hello')
    await b.expect('hello')
    const write = async (socket: typeof a, seed: string) => {
      const id = messageId()
      socket.send({
        t: 'send',
        id,
        body: sealedBody(seed),
      })
      await a.expect('message')
      await b.expect('message')
      return id
    }
    const remove = (browser: Browser, id: unknown) =>
      browser.post<ApiErrorBody>(`${roomOrigin(roomId)}/api/room/messages/delete`, {
        ids: [id],
      })
    const stored = () => runInDurableObject(exports.Room.getByName(roomId), (_, state) =>
      state.storage.sql.exec(`SELECT seq, body, rev, deleted_by FROM messages WHERE kind = 'text' ORDER BY seq`).toArray())
    return {
      owner,
      authenticator,
      roomId,
      ownerId,
      member,
      a,
      b,
      write,
      remove,
      stored,
    }
  }

  it('lets a member take back their own message, and erases it from the room', async () => {
    const { member, a, b, write, remove, stored } = await talk()
    await write(a, 'x')
    const id = await write(b, 'y')

    expect((await remove(member.browser, id)).status).toBe(200)
    const frame = await a.expect('message')
    expect(frame.message).toMatchObject({
      seq: 3,
      id,
      sender: member.userId,
      body: null,
      rev: 4,
      deleted: 'sender',
    })
    expect(await b.expect('message')).toEqual(frame)
    expect(await stored()).toEqual([
      {
        seq: 2,
        body: sealedBody('x'),
        rev: 2,
        deleted_by: null,
      },
      {
        seq: 3,
        body: '',
        rev: 4,
        deleted_by: 'sender',
      },
    ])

    expect((await remove(member.browser, id)).status).toBe(200)
    expect(a.pending()).toBe(0)
    expect((await stored())[1]).toMatchObject({ rev: 4 })
    a.close()
    b.close()
  })

  it('lets an admin delete what someone else wrote, and no one else', async () => {
    const { owner, member, roomId, a, b, write, remove, stored } = await talk()
    const fromOwner = await write(a, 'x')
    const fromMember = await write(b, 'y')

    const refused = await remove(member.browser, fromOwner)
    expect(refused.status).toBe(403)
    expect(refused.body).toEqual({ error: 'forbidden' })
    expect((await remove(new Browser(), fromMember)).status).toBe(401)
    expect((await remove(owner, 'short')).status).toBe(400)
    expect((await remove(owner, messageId())).status).toBe(400)
    const joined = await runInDurableObject(exports.Room.getByName(roomId), (_, state) =>
      state.storage.sql.exec<{ id: string }>(`SELECT id FROM messages WHERE kind = 'joined'`).one().id)
    expect((await remove(owner, joined)).status).toBe(400)
    expect((await upgrade(owner, roomId)).status).toBe(101)
    expect(a.pending()).toBe(0)

    expect((await remove(owner, fromMember)).status).toBe(200)
    expect((await b.expect('message')).message).toMatchObject({
      id: fromMember,
      sender: member.userId,
      body: null,
      deleted: 'admin',
    })
    expect(await stored()).toEqual([
      {
        seq: 2,
        body: sealedBody('x'),
        rev: 2,
        deleted_by: null,
      },
      {
        seq: 3,
        body: '',
        rev: 4,
        deleted_by: 'admin',
      },
    ])
    a.close()
    b.close()
  })

  it('asks an admin for a recent passkey confirmation, but not a member taking back their own', async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
    })
    try {
      const { owner, authenticator, member, roomId, a, b, write, remove } = await talk()
      const fromOwner = await write(a, 'x')
      const fromMember = await write(b, 'y')
      const other = await write(b, 'z')
      vi.setSystemTime(Date.now() + 11 * 60 * 1000)

      const stale = await remove(owner, fromMember)
      expect(stale.status).toBe(403)
      expect(stale.body).toEqual({ error: 'auth_required' })
      expect((await remove(owner, fromOwner)).status).toBe(200)
      expect((await a.expect('message')).message).toMatchObject({ id: fromOwner, deleted: 'sender' })
      expect((await remove(member.browser, other)).status).toBe(200)
      expect((await a.expect('message')).message).toMatchObject({ id: other, deleted: 'sender' })

      expect((await enter(owner, authenticator, roomId)).status).toBe(200)
      await a.expect('members')
      expect((await remove(owner, fromMember)).status).toBe(200)
      expect((await a.expect('message')).message).toMatchObject({ id: fromMember, deleted: 'admin' })
      a.close()
      b.close()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('shows what was deleted to a returning browser, and does not count it as unread', async () => {
    const { owner, member, roomId, a, b, write, remove } = await talk()
    await write(a, 'x')
    const second = await write(a, 'y')
    await write(a, 'z')
    b.close()
    expect((await connect(member.browser, roomId).then(socket => socket.expect('hello'))).unread).toBe(3)

    expect((await remove(owner, second)).status).toBe(200)
    const back = await (await connect(member.browser, roomId, 4)).expect('hello')
    expect(back).toMatchObject({ rev: 5, reset: false, unread: 2 })
    expect(back.messages).toEqual([
      {
        seq: 3,
        id: second,
        sender: expect.any(String),
        kind: 'text',
        body: null,
        target: null,
        reactions: [],
        sentAt: expect.any(Number),
        rev: 5,
        deleted: 'sender',
      },
    ])
    const fresh = await (await connect(member.browser, roomId)).expect('hello')
    expect(fresh.messages.map(message => [message.kind, message.deleted])).toEqual([
      ['joined', null],
      ['text', null],
      ['text', 'sender'],
      ['text', null],
    ])
    a.close()
  })
})

describe('reacting', () => {
  const reaction = (seed: string) => seed.repeat(124)

  it('keeps one reaction for each member on a message, and tells everyone', async () => {
    const { owner, roomId, ownerId } = await room()
    const member = await addMember(owner, roomId)
    const a = await connect(owner, roomId)
    const b = await connect(member.browser, roomId)
    await a.expect('hello')
    await b.expect('hello')
    const id = messageId()
    a.send({
      t: 'send',
      id,
      body: sealedBody(),
    })
    const sent = (await a.expect('message')).message
    await b.expect('message')

    b.send({
      t: 'react',
      id,
      body: reaction('m'),
    })
    const first = await a.expect('message')
    expect(first.message).toEqual({
      ...sent,
      rev: sent.rev + 1,
      reactions: [
        {
          userId: member.userId,
          body: reaction('m'),
        },
      ],
    })
    expect(await b.expect('message')).toEqual(first)

    a.send({
      t: 'react',
      id,
      body: reaction('o'),
    })
    expect((await b.expect('message')).message.reactions).toEqual([
      {
        userId: member.userId,
        body: reaction('m'),
      },
      {
        userId: ownerId,
        body: reaction('o'),
      },
    ])
    await a.expect('message')

    b.send({
      t: 'react',
      id,
      body: reaction('n'),
    })
    expect((await a.expect('message')).message).toMatchObject({
      rev: sent.rev + 3,
      reactions: [
        {
          userId: ownerId,
          body: reaction('o'),
        },
        {
          userId: member.userId,
          body: reaction('n'),
        },
      ],
    })
    await b.expect('message')

    a.send({ t: 'react', id, body: null })
    expect((await b.expect('message')).message.reactions).toEqual([
      {
        userId: member.userId,
        body: reaction('n'),
      },
    ])
    await a.expect('message')
    a.send({ t: 'react', id, body: null })
    b.send({ t: 'react', id, body: null })
    expect((await a.expect('message')).message).toMatchObject({ rev: sent.rev + 5, reactions: [] })
    await b.expect('message')
    expect(a.pending()).toBe(0)

    const hello = await (await connect(member.browser, roomId)).expect('hello')
    expect(hello.unread).toBe(1)
    a.close()
    b.close()
  })

  it('ignores a reaction that is not sealed, or is for something that cannot have one', async () => {
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    const a = await connect(owner, roomId)
    const hello = await a.expect('hello')
    const joined = hello.messages[0]!.id
    const id = messageId()
    a.send({
      t: 'send',
      id,
      body: sealedBody(),
    })
    await a.expect('message')

    for (const body of [
      '\u{1F44D}',
      'x'.repeat(123),
      'x'.repeat(125),
      7,
      undefined,
      { emoji: 1 },
    ])
      a.send({ t: 'react', id, body })
    a.send({
      t: 'react',
      id: joined,
      body: reaction('x'),
    })
    a.send({
      t: 'react',
      id: messageId(),
      body: reaction('x'),
    })
    a.send({
      t: 'react',
      id: 'short',
      body: reaction('x'),
    })

    a.send({
      t: 'react',
      id,
      body: reaction('x'),
    })
    expect((await a.expect('message')).message.reactions).toHaveLength(1)
    expect((await owner.post(`${roomOrigin(roomId)}/api/room/messages/delete`, {
      ids: [id],
    })).status).toBe(200)
    expect((await a.expect('message')).message).toMatchObject({ deleted: 'sender', reactions: [] })
    a.send({
      t: 'react',
      id,
      body: reaction('y'),
    })
    await runInDurableObject(exports.Room.getByName(roomId), (_, state) => {
      expect(state.storage.sql.exec('SELECT reactions FROM messages WHERE id = ?', id).one().reactions).toBeNull()
    })

    expect((await admin(owner, roomId, 'members/suspend', { userId: member.userId })).status).toBe(200)
    await a.expect('members')
    expect((await a.expect('message')).message.kind).toBe('suspended')
    expect(a.pending()).toBe(0)
    a.close()
  })

  it('keeps the reactions of a member who is suspended later, and sends them with the history', async () => {
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    const a = await connect(owner, roomId)
    const b = await connect(member.browser, roomId)
    await a.expect('hello')
    await b.expect('hello')
    const id = messageId()
    a.send({
      t: 'send',
      id,
      body: sealedBody(),
    })
    await a.expect('message')
    b.send({
      t: 'react',
      id,
      body: reaction('m'),
    })
    await a.expect('message')
    await admin(owner, roomId, 'members/suspend', { userId: member.userId })

    const hello = await (await connect(owner, roomId)).expect('hello')
    expect(hello.messages.find(message => message.id === id)!.reactions).toEqual([
      {
        userId: member.userId,
        body: reaction('m'),
      },
    ])
    const back = await (await connect(owner, roomId, 2)).expect('hello')
    expect(back.messages.map(message => [message.kind, message.reactions.length])).toEqual([
      ['text', 1],
      ['suspended', 0],
    ])
    a.close()
  })
})

describe('when access ends', () => {
  it('closes the sockets of a suspended member and tells the others', async () => {
    const { owner, roomId, ownerId } = await room()
    const member = await addMember(owner, roomId)
    const a = await connect(owner, roomId)
    const b = await connect(member.browser, roomId)
    await a.expect('hello')
    expect((await b.expect('hello')).members).toHaveLength(2)

    expect((await admin(owner, roomId, 'members/suspend', { userId: member.userId })).status).toBe(200)
    expect(await b.expect('closed')).toEqual({ t: 'closed', reason: 'not_entered' })
    expect(await b.closed).toBe(4401)
    expect(await a.expect('members')).toEqual({
      t: 'members',
      members: [
        {
          userId: ownerId,
          name: SEALED_NAME,
          displayName: null,
          icon: null,
          admin: true,
          status: 'active',
        },
        {
          userId: member.userId,
          name: expect.any(String),
          displayName: null,
          icon: null,
          admin: false,
          status: 'suspended',
        },
      ],
    })
    expect((await a.expect('message')).message).toMatchObject({
      sender: null,
      kind: 'suspended',
      body: null,
      target: member.userId,
    })

    a.send({
      t: 'send',
      id: messageId(),
      body: sealedBody(),
    })
    await a.expect('message')
    expect(b.pending()).toBe(0)
    expect(await (await connect(member.browser, roomId)).closed).toBe(4401)
    a.close()
  })

  it('closes the socket of a revoked entry pass and keeps the member\'s other devices', async () => {
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    const laptop = new Browser()
    await enter(laptop, member.authenticator, roomId)
    const onPhone = await connect(member.browser, roomId)
    const onLaptop = await connect(laptop, roomId)
    await onPhone.expect('hello')
    await onLaptop.expect('hello')

    const passes = (await adminState(owner, roomId)).body.members[1]!.passes
    await admin(owner, roomId, 'passes/revoke', { userId: member.userId, passId: passes[0]!.id })
    expect(await onLaptop.expect('closed')).toEqual({ t: 'closed', reason: 'not_entered' })
    expect(await onLaptop.closed).toBe(4401)
    expect(await onPhone.expect('members')).toMatchObject({ t: 'members' })
    onPhone.send({
      t: 'send',
      id: messageId(),
      body: sealedBody(),
    })
    expect((await onPhone.expect('message')).message.sender).toBe(member.userId)
    onPhone.close()
  })

  it('keeps the socket of a browser that confirms its passkey again', async () => {
    const { owner, authenticator, roomId, ownerId } = await room()
    await addMember(owner, roomId)
    const socket = await connect(owner, roomId)
    await socket.expect('hello')
    const ids = () => runInDurableObject(exports.Room.getByName(roomId), (_, state) =>
      state.storage.sql.exec<{ id: number }>('SELECT id FROM passes ORDER BY id').toArray().map(row => row.id))
    const before = await ids()

    const cookie = owner.cookies.get(roomOrigin(roomId))!.get('__Host-pass')
    expect((await enter(owner, authenticator, roomId)).status).toBe(200)
    expect(owner.cookies.get(roomOrigin(roomId))!.get('__Host-pass')).not.toBe(cookie)
    expect(await ids()).toEqual(before)
    await socket.expect('members')
    const id = messageId()
    socket.send({
      t: 'send',
      id,
      body: sealedBody(),
    })
    expect((await socket.expect('message')).message).toMatchObject({ id, sender: ownerId })
    socket.close()
  })

  it('closes the socket when another member enters from the same browser', async () => {
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    const socket = await connect(member.browser, roomId)
    await socket.expect('hello')
    const other = await addMember(owner, roomId)
    await socket.expect('members')
    await socket.expect('members')
    await socket.expect('message')

    const origin = roomOrigin(roomId)
    const options = await new Browser().post<AuthOptionsResponse>(`${origin}/api/room/auth/options`)
    const credential = await other.authenticator.get(origin, options.body.options)
    expect((await member.browser.post(`${origin}/api/room/auth/finish`, { credential })).status).toBe(200)
    expect(await socket.expect('closed')).toEqual({ t: 'closed', reason: 'not_entered' })
    expect((await (await connect(member.browser, roomId)).expect('hello')).userId).toBe(other.userId)
  })

  it('never gives a new entry pass the number of one that was removed', async () => {
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    const laptop = new Browser()
    await enter(laptop, member.authenticator, roomId)
    const ids = () => runInDurableObject(exports.Room.getByName(roomId), (_, state) =>
      state.storage.sql.exec<{ id: number }>('SELECT id FROM passes ORDER BY id').toArray().map(row => row.id))
    const before = await ids()
    const last = before.at(-1)!
    await admin(owner, roomId, 'passes/revoke', { userId: member.userId, passId: last })
    expect(await ids()).toEqual(before.slice(0, -1))
    await enter(new Browser(), member.authenticator, roomId)
    expect(await ids()).toEqual([
      ...before.slice(0, -1),
      last + 1,
    ])
  })

  it('tells everyone when a member joins or becomes an admin', async () => {
    const { owner, roomId } = await room()
    const a = await connect(owner, roomId)
    await a.expect('hello')
    const member = await addMember(owner, roomId)
    expect((await a.expect('members')).members.map(row => row.status)).toEqual(['active', 'invited'])
    expect((await a.expect('members')).members.map(row => row.status)).toEqual(['active', 'active'])
    expect((await a.expect('message')).message).toEqual({
      seq: 1,
      id: expect.stringMatching(/^[\w-]{22}$/),
      sender: null,
      kind: 'joined',
      body: null,
      target: member.userId,
      reactions: [],
      sentAt: expect.any(Number),
      rev: 1,
      deleted: null,
    })
    await admin(owner, roomId, 'members/role', { userId: member.userId, admin: true })
    expect((await a.expect('members')).members.map(row => row.admin)).toEqual([true, true])
    expect((await a.expect('message')).message).toMatchObject({ seq: 2, kind: 'admin_added', target: member.userId })
    await admin(owner, roomId, 'members/role', { userId: member.userId, admin: true })
    expect((await a.expect('members')).members.map(row => row.admin)).toEqual([true, true])
    await admin(owner, roomId, 'members/role', { userId: member.userId, admin: false })
    expect((await a.expect('members')).members.map(row => row.admin)).toEqual([true, false])
    expect((await a.expect('message')).message).toMatchObject({ seq: 3, kind: 'admin_removed', target: member.userId })
    expect(a.pending()).toBe(0)
    a.close()
  })

  it('tells everyone when a member leaves, and when they come back', async () => {
    const { owner, roomId } = await room()
    const member = await addMember(owner, roomId)
    const a = await connect(owner, roomId)
    const b = await connect(member.browser, roomId)
    expect((await a.expect('hello')).messages.map(message => message.kind)).toEqual(['joined'])
    await b.expect('hello')

    expect((await member.browser.post(`${roomOrigin(roomId)}/api/room/leave`)).status).toBe(200)
    expect(await b.expect('closed')).toEqual({ t: 'closed', reason: 'not_entered' })
    await a.expect('members')
    expect((await a.expect('message')).message).toMatchObject({ kind: 'left', target: member.userId, sender: null })

    const again = await invite(owner, roomId, member.userId)
    expect((await a.expect('members')).members.map(row => row.status)).toEqual(['active', 'invited'])
    expect((await join(new Browser(), new SoftAuthenticator(), roomId, again)).status).toBe(200)
    expect((await a.expect('members')).members.map(row => row.status)).toEqual(['active', 'active'])
    expect((await a.expect('message')).message).toMatchObject({ seq: 3, kind: 'returned', target: member.userId })
    expect(a.pending()).toBe(0)
    a.close()
  })
})
