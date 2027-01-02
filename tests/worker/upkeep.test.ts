import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QUIET_PERIOD } from '../../src/shared/lifetime.ts'
import { ROOM_ID_ALPHABET } from '../../src/shared/subdomain.ts'
import { Room } from '../../src/worker/room/index.ts'
import { SoftAuthenticator } from '../support/authenticator/core/index.ts'
import { Browser, createRoom, openRoom, runSchedule } from './support/client.ts'

const DAY = 24 * 60 * 60 * 1000

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

function visitOf(roomId: string, from: number): number {
  const day = Math.ceil(from / DAY)
  const wait = ROOM_ID_ALPHABET.indexOf(roomId[0]!) - day % ROOM_ID_ALPHABET.length
  return (day + (wait + ROOM_ID_ALPHABET.length) % ROOM_ID_ALPHABET.length) * DAY
}

async function listed(roomId: string): Promise<boolean> {
  return await env.DB.prepare('SELECT 1 FROM rooms WHERE id = ?').bind(roomId).first() !== null
}

describe('the daily visit', () => {
  it('sets the alarm of a room that lost it', async () => {
    const { roomId } = await openRoom(new Browser(), new SoftAuthenticator())
    const stub = exports.Room.getByName(roomId)
    const createdAt = await runInDurableObject(stub, async (_, state) => {
      await state.storage.deleteAlarm()
      return state.storage.sql.exec<{ created_at: number }>('SELECT created_at FROM room').one().created_at
    })
    await evictDurableObject(stub)

    const alarms: (number | null)[] = []
    const { wake } = Room.prototype
    vi.spyOn(Room.prototype, 'wake').mockImplementation(async function (this: Room) {
      const { ctx } = this as unknown as { ctx: DurableObjectState }
      const held = await wake.call(this)
      if (ctx.id.name === roomId)
        alarms.push(await ctx.storage.getAlarm())
      return held
    })
    const visit = visitOf(roomId, Date.now() + 2 * DAY)
    await runSchedule(visit - DAY)
    await runSchedule(visit + DAY)
    expect(alarms).toEqual([])
    await runSchedule(visit)
    expect(alarms).toEqual([createdAt + QUIET_PERIOD.unjoined])
    expect(await listed(roomId)).toBe(true)
  })

  it('takes a room off the list that holds nothing, unless it was only just created', async () => {
    const { roomId } = await createRoom(new Browser())
    const stub = exports.Room.getByName(roomId)
    await runInDurableObject(stub, (_, state) => state.storage.deleteAll())
    await evictDurableObject(stub)

    const visit = visitOf(roomId, Date.now())
    const age = (time: number) => env.DB.prepare('UPDATE rooms SET created_at = ? WHERE id = ?').bind(visit - time, roomId).run()
    await age(DAY)
    await runSchedule(visit)
    expect(await listed(roomId)).toBe(true)
    await age(DAY + 1)
    await runSchedule(visit)
    expect(await listed(roomId)).toBe(false)
  })

  it('goes on when a room cannot be reached', async () => {
    const problem = vi.spyOn(console, 'error').mockImplementation(() => {})
    const now = Date.now()
    for (const id of ['unreachable', 'unused'])
      await env.DB.prepare('INSERT INTO rooms (id, created_at) VALUES (?, ?)').bind(id, now - 2 * DAY).run()
    const { wake } = Room.prototype
    vi.spyOn(Room.prototype, 'wake').mockImplementation(async function (this: Room) {
      if ((this as unknown as { ctx: DurableObjectState }).ctx.id.name === 'unreachable')
        throw new Error('The object is overloaded')
      return await wake.call(this)
    })
    await runSchedule(visitOf('u', now))
    expect(problem).toHaveBeenCalledOnce()
    expect(await listed('unreachable')).toBe(true)
    expect(await listed('unused')).toBe(false)
  })
})
