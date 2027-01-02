import type { Room } from './room/index.ts'
import { ROOM_ID_ALPHABET } from '../shared/subdomain.ts'
import { removeEntry } from './directory.ts'
import { logProblem } from './log.ts'

const DAY = 24 * 60 * 60 * 1000
const CONCURRENCY = 20

export async function visitRooms(db: D1Database, rooms: DurableObjectNamespace<Room>, now: number): Promise<void> {
  const first = ROOM_ID_ALPHABET[Math.floor(now / DAY) % ROOM_ID_ALPHABET.length]!
  const { results: queue } = await db.prepare('SELECT id FROM rooms WHERE substr(id, 1, 1) = ? AND created_at < ?')
    .bind(first, now - DAY)
    .all<{ id: string }>()

  async function visit(id: string): Promise<void> {
    try {
      if (await rooms.getByName(id).wake())
        return
      console.warn(`The directory listed ${id}, which holds nothing`)
      await removeEntry(db, id)
    }
    catch (error) {
      logProblem(`The room ${id} could not be visited`, error)
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let entry = queue.pop(); entry; entry = queue.pop())
      await visit(entry.id)
  }))
}
