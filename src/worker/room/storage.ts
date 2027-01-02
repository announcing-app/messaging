import type { StorageUse } from '../../shared/images.ts'
import { EXPANDED_CAPACITY, EXPANSION_DAYS, EXPANSION_WRITERS, MESSAGE_OVERHEAD, TEXT_RESERVE } from '../../shared/images.ts'

const DAY = 24 * 60 * 60 * 1000

export function expandCapacity(sql: SqlStorage, now: number): void {
  sql.exec(
    `UPDATE room SET capacity = ?1
     WHERE capacity_fixed = 0 AND capacity < ?1 AND created_at <= ?2
       AND (SELECT COUNT(*) FROM (SELECT 1 FROM users WHERE wrote_at IS NOT NULL LIMIT ?3)) = ?3`,
    EXPANDED_CAPACITY,
    now - EXPANSION_DAYS * DAY,
    EXPANSION_WRITERS,
  )
}

export function fixCapacity(sql: SqlStorage, capacity: number): void {
  sql.exec('UPDATE room SET capacity = ?, capacity_fixed = 1', capacity)
}

export function storageUse(sql: SqlStorage): StorageUse {
  const { used, capacity, capacity_fixed } = sql.exec<{ used: number, capacity: number, capacity_fixed: number }>(
    'SELECT used, capacity, capacity_fixed FROM room',
  ).one()
  return { used, capacity, expands: capacity_fixed === 0 && capacity < EXPANDED_CAPACITY }
}

export function fitsImage(sql: SqlStorage, size: number, now: number): boolean {
  expandCapacity(sql, now)
  const { used, capacity } = storageUse(sql)
  return used + size <= capacity
}

export function fitsText(sql: SqlStorage, size: number, now: number): boolean {
  expandCapacity(sql, now)
  const { used, capacity } = storageUse(sql)
  return used + size <= capacity + TEXT_RESERVE
}

export function recountStorage(sql: SqlStorage): number {
  return sql.exec<{ used: number }>(`
    UPDATE room SET used =
      (SELECT COALESCE(SUM(${MESSAGE_OVERHEAD} + length(body) + COALESCE(length(reactions), 0)), 0) FROM messages)
      + (SELECT COALESCE(SUM(length(thumbnail) + length(image)), 0) FROM images)
      + (SELECT COALESCE(SUM(length(icon)), 0) FROM users)
    RETURNING used
  `).one().used
}
