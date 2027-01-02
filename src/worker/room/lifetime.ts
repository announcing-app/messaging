import type { DeletionNotice } from '../../shared/chat.ts'
import type { PlannedDeletion } from '../../shared/lifetime.ts'
import { deletionTime, QUIET_PERIOD } from '../../shared/lifetime.ts'

export type LifeStep =
  | { act: 'delete', at: number, notice: DeletionNotice | null }
  | { act: 'notify', at: number, notice: DeletionNotice }

function hasJoined(sql: SqlStorage): boolean {
  return sql.exec('SELECT 1 FROM users WHERE joined_at IS NOT NULL LIMIT 2').toArray().length > 1
}

export function lastWritten(sql: SqlStorage): { seq: number, at: number } | undefined {
  const row = sql.exec<{ seq: number, sent_at: number }>(
    'SELECT seq, sent_at FROM messages WHERE sender IS NOT NULL ORDER BY seq DESC LIMIT 1',
  ).toArray()[0]
  return row && { seq: row.seq, at: row.sent_at }
}

export function nextStep(sql: SqlStorage): LifeStep | undefined {
  const room = sql.exec<{ created_at: number, setup_expires_at: number | null, closed_at: number | null }>(
    'SELECT created_at, setup_expires_at, closed_at FROM room',
  ).toArray()[0]
  if (!room)
    return undefined
  const over = room.closed_at ?? room.setup_expires_at
  if (over !== null)
    return { act: 'delete', at: over, notice: null }

  const joined = hasJoined(sql)
  const notice = joined
    ? 'idle'
    : 'unjoined'
  const written = joined
    ? lastWritten(sql)
    : undefined
  const given = sql.exec<{ sent_at: number }>(
    'SELECT sent_at FROM messages WHERE seq > ? AND kind = ? ORDER BY seq DESC LIMIT 1',
    written?.seq ?? 0,
    notice,
  ).toArray()[0]
  return given
    ? {
        act: 'delete',
        at: deletionTime(notice, given.sent_at),
        notice,
      }
    : { act: 'notify', at: (written?.at ?? room.created_at) + QUIET_PERIOD[notice], notice }
}

export function plannedDeletion(sql: SqlStorage): PlannedDeletion | null {
  const step = nextStep(sql)
  if (!step?.notice)
    return null
  if (step.act === 'delete')
    return { reason: step.notice, at: step.at }
  return step.notice === 'unjoined'
    ? {
        reason: step.notice,
        at: deletionTime(step.notice, step.at),
      }
    : null
}
