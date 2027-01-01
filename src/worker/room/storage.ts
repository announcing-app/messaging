import type { StorageUse } from '../../shared/images.ts'
import { TEXT_RESERVE } from '../../shared/images.ts'

export function storageUse(sql: SqlStorage): StorageUse {
  const { used, capacity } = sql.exec<{ used: number, capacity: number }>('SELECT used, capacity FROM room').one()
  return { used, capacity }
}

export function fitsImage(sql: SqlStorage, size: number): boolean {
  const { used, capacity } = storageUse(sql)
  return used + size <= capacity
}

export function fitsText(sql: SqlStorage, size: number): boolean {
  const { used, capacity } = storageUse(sql)
  return used + size <= capacity + TEXT_RESERVE
}

export function recountStorage(sql: SqlStorage): number {
  return sql.exec<{ used: number }>(`
    UPDATE room SET used =
      (SELECT COALESCE(SUM(length(body) + COALESCE(length(reactions), 0)), 0) FROM messages)
      + (SELECT COALESCE(SUM(length(thumbnail) + length(image)), 0) FROM images)
      + (SELECT COALESCE(SUM(length(icon)), 0) FROM users)
    RETURNING used
  `).one().used
}
