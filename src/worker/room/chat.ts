import type { MemberStatus } from '../../shared/api.ts'
import type { ChatMember, ChatMessage, ContentKind, MessageKind, Reaction, SystemKind } from '../../shared/chat.ts'
import { HISTORY_PAGE_LENGTH, HISTORY_PAGE_SIZE, isContent, SYNC_LENGTH, SYNC_LIMIT } from '../../shared/chat.ts'

interface MessageRow extends Record<string, SqlStorageValue> {
  seq: number
  id: string
  sender: string | null
  kind: string
  body: string
  target: string | null
  reactions: string | null
  sent_at: number
  rev: number
  deleted_by: string | null
}

const COLUMNS = 'seq, id, sender, kind, body, target, reactions, sent_at, rev, deleted_by'

function toMessage(row: MessageRow): ChatMessage {
  const deleted = row.deleted_by === 'sender' || row.deleted_by === 'admin'
    ? row.deleted_by
    : null
  return {
    seq: row.seq,
    id: row.id,
    sender: row.sender,
    kind: row.kind as MessageKind,
    body: deleted || !isContent(row.kind)
      ? null
      : row.body,
    target: row.target,
    reactions: row.reactions === null
      ? []
      : JSON.parse(row.reactions) as Reaction[],
    sentAt: row.sent_at,
    rev: row.rev,
    deleted,
  }
}

export function currentRev(sql: SqlStorage): number {
  return sql.exec<{ rev: number }>('SELECT rev FROM room').one().rev
}

function nextRev(sql: SqlStorage): number {
  return sql.exec<{ rev: number }>('UPDATE room SET rev = rev + 1 RETURNING rev').one().rev
}

export function findMessage(sql: SqlStorage, id: string): ChatMessage | undefined {
  const row = sql.exec<MessageRow>(`SELECT ${COLUMNS} FROM messages WHERE id = ?`, id).toArray()[0]
  return row && toMessage(row)
}

export function storedBody(sql: SqlStorage, id: string): string | undefined {
  return sql.exec<{ body: string }>('SELECT body FROM messages WHERE id = ?', id).toArray()[0]?.body
}

export function insertMessage(sql: SqlStorage, input: { id: string, sender: string, kind: ContentKind, body: string, now: number }): ChatMessage {
  const row = sql.exec<MessageRow>(
    `INSERT INTO messages (id, sender, kind, body, sent_at, rev) VALUES (?, ?, ?, ?, ?, ?) RETURNING ${COLUMNS}`,
    input.id,
    input.sender,
    input.kind,
    input.body,
    input.now,
    nextRev(sql),
  ).one()
  sql.exec('UPDATE users SET wrote_at = ? WHERE id = ? AND wrote_at IS NULL', input.now, input.sender)
  return toMessage(row)
}

export function insertSystemMessage(sql: SqlStorage, input: { id: string, kind: SystemKind, target: string | null, now: number }): ChatMessage {
  const row = sql.exec<MessageRow>(
    `INSERT INTO messages (id, kind, body, target, sent_at, rev) VALUES (?, ?, '', ?, ?, ?) RETURNING ${COLUMNS}`,
    input.id,
    input.kind,
    input.target,
    input.now,
    nextRev(sql),
  ).one()
  if (input.kind === 'joined')
    sql.exec('UPDATE users SET read_seq = ? WHERE id = ? AND read_seq = 0', row.seq, input.target)
  return toMessage(row)
}

export function deleteMessage(sql: SqlStorage, id: string, by: 'sender' | 'admin', now: number): ChatMessage {
  const row = sql.exec<MessageRow>(
    `UPDATE messages SET body = '', reactions = NULL, deleted_at = ?, deleted_by = ?, rev = ? WHERE id = ? RETURNING ${COLUMNS}`,
    now,
    by,
    nextRev(sql),
    id,
  ).one()
  sql.exec('DELETE FROM images WHERE seq = ?', row.seq)
  sql.exec('DELETE FROM previews WHERE seq = ?', row.seq)
  return toMessage(row)
}

export function setReaction(sql: SqlStorage, id: string, userId: string, body: string | null): ChatMessage | undefined {
  const message = findMessage(sql, id)
  if (!message || !isContent(message.kind) || message.deleted)
    return undefined
  const others = message.reactions.filter(reaction => reaction.userId !== userId)
  if (body === null && others.length === message.reactions.length)
    return undefined
  const next: Reaction[] = body === null
    ? others
    : [
        ...others,
        { userId, body },
      ]
  const row = sql.exec<MessageRow>(
    `UPDATE messages SET reactions = ?, rev = ? WHERE id = ? RETURNING ${COLUMNS}`,
    next.length > 0
      ? JSON.stringify(next)
      : null,
    nextRev(sql),
    id,
  ).one()
  return toMessage(row)
}

function takeUpTo(rows: Iterable<MessageRow>, limit: number, length: number): { messages: ChatMessage[], more: boolean } {
  const messages: ChatMessage[] = []
  let taken = 0
  for (const row of rows) {
    taken += row.body.length + (row.reactions?.length ?? 0)
    if (messages.length === limit || (messages.length > 0 && taken > length))
      return { messages, more: true }
    messages.push(toMessage(row))
  }
  return { messages, more: false }
}

export function pageBefore(sql: SqlStorage, before: number | undefined): { messages: ChatMessage[], more: boolean } {
  const rows = sql.exec<MessageRow>(
    `SELECT ${COLUMNS} FROM messages WHERE seq < ? ORDER BY seq DESC LIMIT ?`,
    before ?? Number.MAX_SAFE_INTEGER,
    HISTORY_PAGE_SIZE + 1,
  )
  const { messages, more } = takeUpTo(rows, HISTORY_PAGE_SIZE, HISTORY_PAGE_LENGTH)
  return {
    messages: messages.reverse(),
    more,
  }
}

export function changedSince(sql: SqlStorage, rev: number): ChatMessage[] | undefined {
  const rows = sql.exec<MessageRow>(
    `SELECT ${COLUMNS} FROM messages WHERE rev > ? ORDER BY seq LIMIT ?`,
    rev,
    SYNC_LIMIT + 1,
  )
  const { messages, more } = takeUpTo(rows, SYNC_LIMIT, SYNC_LENGTH)
  return more
    ? undefined
    : messages
}

export function readSeqOf(sql: SqlStorage, userId: string): number {
  return sql.exec<{ read_seq: number }>('SELECT read_seq FROM users WHERE id = ?', userId).toArray()[0]?.read_seq ?? 0
}

export function markRead(sql: SqlStorage, userId: string, seq: number): number | undefined {
  const last = sql.exec<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM messages').one().seq ?? 0
  return sql.exec<{ read_seq: number }>(
    'UPDATE users SET read_seq = ?1 WHERE id = ?2 AND read_seq < ?1 RETURNING read_seq',
    Math.min(seq, last),
    userId,
  ).toArray()[0]?.read_seq
}

export function unreadCount(sql: SqlStorage, userId: string, limit = -1): number {
  return sql.exec<{ n: number }>(
    `SELECT COUNT(*) AS n FROM (
       SELECT 1 FROM messages
       WHERE seq > (SELECT read_seq FROM users WHERE id = ?1)
         AND (sender IS NULL OR sender <> ?1)
         AND deleted_by IS NULL
       LIMIT ?2
     )`,
    userId,
    limit,
  ).one().n
}

export function chatMembers(sql: SqlStorage): ChatMember[] {
  return sql.exec<{ id: string, name: string, display_name: string | null, icon: number | null, admin: number, status: MemberStatus }>(
    'SELECT id, name, display_name, CASE WHEN icon IS NULL THEN NULL ELSE icon_version END AS icon, admin, status FROM users ORDER BY position',
  ).toArray().map(row => ({
    userId: row.id,
    name: row.name,
    displayName: row.display_name,
    icon: row.icon,
    admin: row.admin === 1,
    status: row.status,
  }))
}
