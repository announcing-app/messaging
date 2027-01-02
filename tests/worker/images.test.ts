import type { ApiErrorBody } from '../../src/shared/api.ts'
import type { ImagesResponse } from '../../src/shared/images.ts'
import type { TestImage } from './support/client.ts'
import { runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { SEALED_IMAGE_MAX_SIZE, SEALED_THUMBNAIL_MAX_SIZE, TEXT_RESERVE } from '../../src/shared/images.ts'
import { migrate, ROOM_MIGRATIONS } from '../../src/worker/room/schema.ts'
import { recountStorage, storageUse } from '../../src/worker/room/storage.ts'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import {
  addMember,
  admin,
  adminState,
  Browser,
  connect,
  enter,
  messageId,
  newImage,
  openRoom,
  roomOrigin,
  sealedBody,
  sealedBytes,
  sendImage,
  setPassphrase,
} from './support/client.ts'

async function room() {
  const owner = new Browser()
  const authenticator = new SoftAuthenticator()
  const { roomId } = await openRoom(owner, authenticator)
  expect((await setPassphrase(owner, roomId)).status).toBe(200)
  const ownerId = (await adminState(owner, roomId)).body.userId
  const member = await addMember(owner, roomId)
  const origin = roomOrigin(roomId)
  const inRoom = <T>(action: (sql: SqlStorage) => T) =>
    runInDurableObject(exports.Room.getByName(roomId), (_, state) => action(state.storage.sql))
  return {
    owner,
    ownerId,
    authenticator,
    member,
    roomId,
    inRoom,
    used: () => inRoom(sql => storageUse(sql).used),
    setCapacity: (capacity: number) => inRoom(sql => void sql.exec('UPDATE room SET capacity = ?', capacity)),
    send: (browser: Browser, image: TestImage) => sendImage(browser, roomId, image),
    remove: (browser: Browser, ids: unknown) => browser.post<ApiErrorBody>(`${origin}/api/room/messages/delete`, { ids }),
    list: (browser: Browser, query = '') => browser.get<ImagesResponse & ApiErrorBody>(`${origin}/api/room/images${query}`),
    read: async (browser: Browser, id: string, part = '') => {
      const response = await browser.fetch('GET', `${origin}/api/room/images/${id}${part}`)
      return {
        status: response.status,
        type: response.headers.get('Content-Type'),
        cache: response.headers.get('Cache-Control'),
        sniffing: response.headers.get('X-Content-Type-Options'),
        bytes: new Uint8Array(await response.arrayBuffer()),
      }
    },
  }
}

describe('sending an image', () => {
  it('stores what was sealed, tells everyone, and hands each part out on its own', async () => {
    const { owner, member, roomId, send, read } = await room()
    const a = await connect(owner, roomId)
    const b = await connect(member.browser, roomId)
    await a.expect('hello')
    await b.expect('hello')

    const image = newImage()
    expect((await send(member.browser, image)).status).toBe(200)
    const frame = await a.expect('message')
    expect(frame.message).toMatchObject({
      seq: 2,
      id: image.id,
      sender: member.userId,
      kind: 'image',
      body: image.body,
      target: null,
      reactions: [],
      rev: 2,
      deleted: null,
    })
    expect(await b.expect('message')).toEqual(frame)

    expect(await read(owner, image.id)).toEqual({
      status: 200,
      type: 'application/octet-stream',
      cache: 'no-store',
      sniffing: 'nosniff',
      bytes: image.image,
    })
    expect(await read(owner, image.id, '/thumbnail')).toMatchObject({ status: 200, bytes: image.thumbnail })

    const back = await connect(owner, roomId)
    const hello = await back.expect('hello')
    expect(hello.messages.at(-1)).toEqual(frame.message)
    for (const socket of [a, b, back])
      socket.close()
  })

  it('counts as unread for the others, and can be reacted to', async () => {
    const { owner, member, roomId, send } = await room()
    const image = newImage()
    expect((await send(member.browser, image)).status).toBe(200)
    const a = await connect(owner, roomId)
    expect((await a.expect('hello')).unread).toBe(2)
    const body = 'r'.repeat(124)
    a.send({ t: 'react', id: image.id, body })
    expect((await a.expect('message')).message.reactions).toMatchObject([
      { body },
    ])
    a.close()
  })

  it('stores a repeated send once, and refuses the same identifier for anything else', async () => {
    const { owner, member, roomId, send, inRoom } = await room()
    const a = await connect(owner, roomId)
    await a.expect('hello')
    const image = newImage()
    expect((await send(member.browser, image)).status).toBe(200)
    await a.expect('message')
    expect((await send(member.browser, image)).status).toBe(200)
    expect(a.pending()).toBe(0)

    const duplicate = {
      status: 409,
      body: { error: 'duplicate' },
    }
    expect(await send(member.browser, {
      ...image,
      body: 'j'.repeat(124),
    })).toMatchObject(duplicate)
    expect(await send(owner, image)).toMatchObject(duplicate)
    const id = messageId()
    a.send({
      t: 'send',
      id,
      body: sealedBody(),
    })
    await a.expect('message')
    expect(await send(owner, newImage({
      id,
      body: sealedBody(),
    }))).toMatchObject(duplicate)
    a.send({ t: 'send', id: image.id, body: image.body })
    expect(await a.expect('rejected')).toEqual({ t: 'rejected', id: image.id, reason: 'duplicate' })
    expect(await inRoom(sql => sql.exec('SELECT COUNT(*) AS n FROM images').one().n)).toBe(1)
    a.close()
  })

  it('takes the largest sealed image, and nothing larger, unsealed or incomplete', async () => {
    const { owner, roomId, send, read, inRoom } = await room()
    const largest = newImage({
      thumbnail: sealedBytes(SEALED_THUMBNAIL_MAX_SIZE),
      image: sealedBytes(SEALED_IMAGE_MAX_SIZE),
    })
    expect((await send(owner, largest)).status).toBe(200)
    expect((await read(owner, largest.id)).bytes).toHaveLength(SEALED_IMAGE_MAX_SIZE)

    const webp = sealedBytes(2000)
    webp.set(new TextEncoder().encode('RIFF'))
    for (const image of [
      newImage({
        image: sealedBytes(SEALED_IMAGE_MAX_SIZE + 1),
      }),
      newImage({
        thumbnail: sealedBytes(SEALED_THUMBNAIL_MAX_SIZE + 1),
      }),
      newImage({ image: webp }),
      newImage({ thumbnail: webp }),
      newImage({
        image: sealedBytes(29),
      }),
      newImage({
        thumbnail: new Uint8Array(),
      }),
      newImage({ id: 'short' }),
      newImage({ body: 'not sealed' }),
    ]) {
      expect(await send(owner, image)).toMatchObject({
        status: 400,
        body: { error: 'bad_request' },
      })
    }
    const url = `${roomOrigin(roomId)}/api/room/images`
    for (const body of [
      'not a form',
      {},
      new FormData(),
    ])
      expect((await owner.post(url, body)).status).toBe(400)
    const flood = new FormData()
    flood.set('image', new Blob([
      sealedBytes(1_200_000),
    ]))
    expect(await owner.post(url, flood)).toMatchObject({
      status: 413,
      body: { error: 'too_large' },
    })
    expect(await inRoom(sql => sql.exec('SELECT COUNT(*) AS n FROM images').one().n)).toBe(1)
  })

  it('belongs to members who are in the room', async () => {
    const { owner, member, roomId, send, read, list } = await room()
    const image = newImage()
    expect((await send(member.browser, image)).status).toBe(200)
    const visitor = new Browser()
    const refused = {
      status: 401,
      body: { error: 'not_entered' },
    }
    expect(await send(visitor, newImage())).toMatchObject(refused)
    expect(await list(visitor)).toMatchObject(refused)
    expect((await read(visitor, image.id)).status).toBe(401)
    expect((await read(visitor, image.id, '/thumbnail')).status).toBe(401)
    expect((await visitor.post(`${roomOrigin(roomId)}/api/room/images`, {}, { Origin: 'http://w3e5r7t9.app.localhost' })).status).toBe(403)

    expect((await admin(owner, roomId, 'members/suspend', { userId: member.userId })).status).toBe(200)
    expect(await send(member.browser, newImage())).toMatchObject(refused)
    expect((await read(member.browser, image.id)).status).toBe(401)
    expect((await read(owner, image.id)).status).toBe(200)
    expect((await read(owner, 'short')).status).toBe(400)
    expect((await read(owner, messageId())).status).toBe(404)
  })
})

describe('the list of images', () => {
  it('goes from the newest to the oldest, a page at a time, without the conversation around them', async () => {
    const { owner, member, roomId, send, list } = await room()
    const a = await connect(owner, roomId)
    await a.expect('hello')
    const ids: string[] = []
    for (let i = 0; i < 62; i++) {
      const image = newImage()
      ids.unshift(image.id)
      expect((await send(i % 2 === 0
        ? owner
        : member.browser, image)).status).toBe(200)
      if (i === 30) {
        a.send({
          t: 'send',
          id: messageId(),
          body: sealedBody(),
        })
      }
    }
    const first = (await list(owner)).body
    expect(first.more).toBe(true)
    expect(first.images.map(image => image.id)).toEqual(ids.slice(0, 60))
    expect(first.images[0]).toEqual({
      seq: 64,
      id: ids[0],
      sender: member.userId,
      body: 'i'.repeat(124),
      sentAt: expect.any(Number),
      size: 2424,
    })
    const rest = (await list(owner, `?before=${first.images.at(-1)!.seq}`)).body
    expect(rest.more).toBe(false)
    expect(rest.images.map(image => image.id)).toEqual(ids.slice(60))
    for (const query of ['?before=x', '?before=0', '?before=1.5'])
      expect((await list(owner, query)).status).toBe(400)
    a.close()
  })
})

describe('deleting several images', () => {
  it('erases them and gives the space back', async () => {
    const { owner, member, roomId, send, remove, read, list, used, inRoom } = await room()
    const images = [
      newImage(),
      newImage(),
      newImage(),
    ]
    for (const image of images)
      expect((await send(member.browser, image)).status).toBe(200)
    expect(await used()).toBe(3 * 2424)
    const a = await connect(owner, roomId)
    await a.expect('hello')

    const [first, second, third] = images.map(image => image.id)
    expect((await remove(member.browser, [first, third])).status).toBe(200)
    expect((await a.expect('message')).message).toMatchObject({
      id: first,
      kind: 'image',
      body: null,
      deleted: 'sender',
    })
    expect((await a.expect('message')).message).toMatchObject({ id: third, deleted: 'sender' })
    expect(await used()).toBe(2424)
    expect((await read(owner, first!)).status).toBe(404)
    expect((await read(owner, second!)).status).toBe(200)
    expect((await list(owner)).body.images.map(image => image.id)).toEqual([second])
    expect(await inRoom(sql => sql.exec('SELECT COUNT(*) AS n FROM images').one().n)).toBe(1)

    expect((await remove(member.browser, [first, second])).status).toBe(200)
    expect((await a.expect('message')).message).toMatchObject({ id: second })
    expect(a.pending()).toBe(0)
    expect(await used()).toBe(0)
    a.close()
  })

  it('needs an admin with a recent passkey as soon as one of them is someone else\'s, and is all or nothing', async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
    })
    try {
      const { owner, authenticator, member, roomId, send, remove, list } = await room()
      const mine = newImage()
      const theirs = newImage()
      expect((await send(owner, mine)).status).toBe(200)
      expect((await send(member.browser, theirs)).status).toBe(200)
      const both = [mine.id, theirs.id]
      expect(await remove(member.browser, both)).toMatchObject({
        status: 403,
        body: { error: 'forbidden' },
      })
      vi.setSystemTime(Date.now() + 11 * 60 * 1000)
      expect(await remove(owner, both)).toMatchObject({
        status: 403,
        body: { error: 'auth_required' },
      })
      expect((await list(owner)).body.images).toHaveLength(2)

      expect((await enter(owner, authenticator, roomId)).status).toBe(200)
      const a = await connect(member.browser, roomId)
      await a.expect('hello')
      expect((await remove(owner, both)).status).toBe(200)
      expect((await a.expect('message')).message).toMatchObject({ id: mine.id, deleted: 'sender' })
      expect((await a.expect('message')).message).toMatchObject({ id: theirs.id, deleted: 'admin' })
      expect((await list(owner)).body.images).toEqual([])
      a.close()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('takes 1 to 100 different identifiers of messages that exist', async () => {
    const { owner, send, remove, list } = await room()
    const image = newImage()
    expect((await send(owner, image)).status).toBe(200)
    for (const ids of [
      undefined,
      image.id,
      [],
      [image.id, image.id],
      [
        image.id,
        messageId(),
      ],
      [image.id, 7],
      Array.from({ length: 101 }, messageId),
    ])
      expect((await remove(owner, ids)).status, JSON.stringify(ids)?.slice(0, 60)).toBe(400)
    expect((await list(owner)).body.images).toHaveLength(1)
  })
})

describe('the storage of a room', () => {
  it('adds up what is stored, whatever changes it', async () => {
    const { owner, member, roomId, send, remove, used, inRoom } = await room()
    const recount = () => inRoom(recountStorage)
    expect(await used()).toBe(0)
    const a = await connect(owner, roomId)
    await a.expect('hello')
    const id = messageId()
    a.send({
      t: 'send',
      id,
      body: sealedBody(),
    })
    await a.expect('message')
    expect(await used()).toBe(88)

    a.send({
      t: 'react',
      id,
      body: 'r'.repeat(124),
    })
    const { reactions } = (await a.expect('message')).message
    expect(await used()).toBe(88 + JSON.stringify(reactions).length)
    expect(await recount()).toBe(88 + JSON.stringify(reactions).length)
    a.send({ t: 'react', id, body: null })
    await a.expect('message')
    expect(await used()).toBe(88)

    const profile = `${roomOrigin(roomId)}/api/room/profile`
    expect((await member.browser.post(profile, {
      icon: 'i'.repeat(21884),
    })).status).toBe(200)
    expect((await member.browser.post(profile, {
      icon: 'j'.repeat(21884),
    })).status).toBe(200)
    expect(await used()).toBe(88 + 21884)
    const image = newImage()
    expect((await send(owner, image)).status).toBe(200)
    expect(await used()).toBe(88 + 21884 + 2424)
    expect(await recount()).toBe(88 + 21884 + 2424)
    expect((await adminState(owner, roomId)).body.storage).toEqual({ used: 88 + 21884 + 2424, capacity: 50_000_000, expands: true })

    expect((await remove(owner, [id, image.id])).status).toBe(200)
    expect((await member.browser.post(profile, { icon: null })).status).toBe(200)
    expect(await used()).toBe(0)
    expect(await recount()).toBe(0)
    a.close()
  })

  it('refuses an image that does not fit, and takes it once something was deleted', async () => {
    const { owner, member, send, remove, setCapacity, used } = await room()
    await setCapacity(5000)
    const first = newImage()
    expect((await send(owner, first)).status).toBe(200)
    const second = newImage()
    expect((await send(member.browser, second)).status).toBe(200)
    expect(await used()).toBe(4848)
    const third = newImage()
    const full = {
      status: 409,
      body: { error: 'storage_full' },
    }
    expect(await send(member.browser, third)).toMatchObject(full)
    expect((await send(member.browser, second)).status).toBe(200)
    const exact = newImage({
      thumbnail: sealedBytes(30),
      image: sealedBytes(31),
    })
    expect(await send(owner, exact)).toMatchObject(full)
    await setCapacity(4848 + 124 + 61)
    expect((await send(owner, exact)).status).toBe(200)
    expect(await send(member.browser, third)).toMatchObject(full)

    expect((await remove(owner, [first.id])).status).toBe(200)
    expect((await send(member.browser, third)).status).toBe(200)
  })

  it('still takes text when it is full, until the reserve is used up too', async () => {
    const { owner, roomId, send, setCapacity, inRoom } = await room()
    const a = await connect(owner, roomId)
    await a.expect('hello')
    const write = (body = sealedBody()) => {
      const id = messageId()
      a.send({ t: 'send', id, body })
      return id
    }
    await setCapacity(0)
    expect((await send(owner, newImage())).status).toBe(409)
    const id = write()
    expect((await a.expect('message')).message).toMatchObject({ id })

    await inRoom(sql => void sql.exec('UPDATE room SET used = ?', TEXT_RESERVE - 88))
    write()
    await a.expect('message')
    const late = write()
    expect(await a.expect('rejected')).toEqual({ t: 'rejected', id: late, reason: 'storage_full' })
    a.send({
      t: 'react',
      id,
      body: 'r'.repeat(124),
    })
    expect(await a.expect('rejected')).toEqual({ t: 'rejected', id, reason: 'storage_full' })
    await inRoom(sql => void recountStorage(sql))
    write()
    await a.expect('message')
    a.close()
  })

  it('is counted for a room made before images', async () => {
    const stub = exports.Room.getByName('migrate9')
    await runInDurableObject(stub, (_, state) => {
      migrate(state.storage)
      const { sql } = state.storage
      for (const name of [
        'messages_inserted',
        'messages_updated',
        'images_inserted',
        'images_deleted',
        'icons_updated',
      ])
        sql.exec(`DROP TRIGGER ${name}`)
      sql.exec('DROP TABLE images')
      sql.exec('ALTER TABLE room DROP COLUMN used')
      sql.exec('ALTER TABLE room DROP COLUMN capacity')
      state.storage.kv.put('schema_version', 8)
      sql.exec(`INSERT INTO room (singleton, id, name, created_at, challenge_key) VALUES (1, 'migrate9', 'Old', 1, x'00')`)
      sql.exec(`INSERT INTO users (id, admin, created_at, position, icon) VALUES ('u', 1, 1, 1, 'icon')`)
      sql.exec(`INSERT INTO messages (id, sender, kind, body, sent_at, rev, reactions) VALUES ('a', 'u', 'text', 'body!', 1, 1, NULL), ('b', 'u', 'text', 'body', 1, 2, '[]')`)
      expect(migrate(state.storage, ROOM_MIGRATIONS.slice(0, 9))).toBe(9)
      expect(storageUse(sql)).toEqual({ used: 15, capacity: 50_000_000, expands: true })
      expect(recountStorage(sql)).toBe(15)
      state.storage.kv.put('schema_version', ROOM_MIGRATIONS.length)
    })
  })
})
