export type Migration = (sql: SqlStorage) => void

export const ROOM_MIGRATIONS: readonly Migration[] = []

export function migrate(storage: DurableObjectStorage, migrations: readonly Migration[] = ROOM_MIGRATIONS): number {
  const current = storage.kv.get<number>('schema_version') ?? 0
  if (current > migrations.length)
    throw new Error(`Room schema version ${current} is newer than this code (${migrations.length})`)
  if (current === migrations.length)
    return current
  storage.transactionSync(() => {
    for (const migration of migrations.slice(current))
      migration(storage.sql)
    storage.kv.put('schema_version', migrations.length)
  })
  return migrations.length
}
