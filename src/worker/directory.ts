export interface DirectoryEntry {
  id: string
  alias: string | null
  location: string | null
}

export async function findEntry(db: D1Database, label: string): Promise<DirectoryEntry | undefined> {
  return await db.prepare('SELECT id, alias, location FROM rooms WHERE id = ?1 OR alias = ?1')
    .bind(label)
    .first<DirectoryEntry>() ?? undefined
}

export async function addEntry(db: D1Database, entry: { id: string, location: string, now: number }): Promise<boolean> {
  const inserted = await db.prepare(
    `INSERT INTO rooms (id, created_at, location)
     SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM rooms WHERE alias = ?1)
     ON CONFLICT DO NOTHING`,
  ).bind(entry.id, entry.now, entry.location).run()
  return inserted.meta.changes === 1
}

export async function removeEntry(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM rooms WHERE id = ?').bind(id).run()
}

export async function setAlias(db: D1Database, id: string, alias: string | null): Promise<boolean> {
  const updated = await db.prepare(
    `UPDATE rooms SET alias = ?2
     WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM rooms WHERE id <> ?1 AND (id = ?2 OR alias = ?2))`,
  ).bind(id, alias).run()
  return updated.meta.changes === 1
}
