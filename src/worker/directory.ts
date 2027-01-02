export interface DirectoryEntry {
  id: string
  alias: string | null
  location: string | null
}

const REMEMBERED_FOR = 5000
const REMEMBERED_LIMIT = 1000
const remembered = new Map<string, { entry: DirectoryEntry, at: number }>()

export function forgetEntries(): void {
  remembered.clear()
}

export async function findEntry(db: D1Database, label: string): Promise<DirectoryEntry | undefined> {
  const entry = await db.prepare('SELECT id, alias, location FROM rooms WHERE id = ?1 OR alias = ?1')
    .bind(label)
    .first<DirectoryEntry>() ?? undefined
  if (remembered.size >= REMEMBERED_LIMIT)
    forgetEntries()
  if (entry) {
    remembered.set(label, {
      entry,
      at: Date.now(),
    })
  }
  else {
    remembered.delete(label)
  }
  return entry
}

export async function recallEntry(db: D1Database, label: string): Promise<DirectoryEntry | undefined> {
  const known = remembered.get(label)
  const age = known && Date.now() - known.at
  return age !== undefined && age >= 0 && age < REMEMBERED_FOR
    ? known!.entry
    : await findEntry(db, label)
}

export async function addEntry(db: D1Database, entry: { id: string, location: string, setupHash: string, now: number }): Promise<boolean> {
  const inserted = await db.prepare(
    `INSERT INTO rooms (id, created_at, location, setup_hash)
     SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (SELECT 1 FROM rooms WHERE alias = ?1)
     ON CONFLICT DO NOTHING`,
  ).bind(entry.id, entry.now, entry.location, entry.setupHash).run()
  return inserted.meta.changes === 1
}

export async function findSetup(db: D1Database, setupHash: string): Promise<string | undefined> {
  const entry = await db.prepare('SELECT id FROM rooms WHERE setup_hash = ?').bind(setupHash).first<{ id: string }>()
  return entry?.id
}

export async function removeEntry(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM rooms WHERE id = ?').bind(id).run()
  forgetEntries()
}

export async function setAlias(db: D1Database, id: string, alias: string | null): Promise<boolean> {
  const updated = await db.prepare(
    `UPDATE rooms SET alias = ?2
     WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM rooms WHERE id <> ?1 AND (id = ?2 OR alias = ?2))`,
  ).bind(id, alias).run()
  forgetEntries()
  return updated.meta.changes === 1
}
