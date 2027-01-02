import type { DeletionNotice } from './chat.ts'

const DAY = 24 * 60 * 60 * 1000

export interface PlannedDeletion {
  reason: DeletionNotice
  at: number
}

export const QUIET_PERIOD: Record<DeletionNotice, number> = {
  unjoined: 23 * DAY,
  idle: 184 * DAY,
}

export const NOTICE_PERIOD: Record<DeletionNotice, number> = {
  unjoined: 7 * DAY,
  idle: 31 * DAY,
}

export function deletionTime(notice: DeletionNotice, noticeAt: number): number {
  return noticeAt + NOTICE_PERIOD[notice]
}
