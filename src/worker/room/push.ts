import type { ContentKind, DeletionNotice } from '../../shared/chat.ts'
import type { PushData, PushMessage, SavePushRequest } from '../../shared/push.ts'
import type { PushOutcome, PushTarget } from '../push/deliver.ts'
import type { VapidKeys } from '../push/vapid.ts'
import { DELETION_NOTICES, isDeletionNotice } from '../../shared/chat.ts'
import { unreadCount } from './chat.ts'

export const PUSH_BATCH = 45
export const PUSH_RETRY_DELAYS = [30_000, 120_000, 600_000, 1_800_000]
export const NOTICE_RETRY_DELAY = 24 * 60 * 60 * 1000
export const PUSH_TOKEN_REUSE = 6 * 60 * 60 * 1000

const UNREAD_LIMIT = 100

export interface WaitingPush {
  passId: number
  endpoint: string
  userId: string
  seq: number
  since: number
}

export interface ComposedPush {
  target: PushTarget
  message: PushMessage
}

const UNANNOUNCED = `messages.seq > MAX(users.read_seq, push_subscriptions.notified_seq)
  AND messages.deleted_by IS NULL
  AND (messages.sender <> users.id OR messages.kind IN (${DELETION_NOTICES.map(kind => `'${kind}'`).join(', ')}))`

export function readVapidKeys(sql: SqlStorage): VapidKeys | undefined {
  const row = sql.exec<{ push_public_key: string | null, push_private_key: ArrayBuffer | null }>(
    'SELECT push_public_key, push_private_key FROM room',
  ).toArray()[0]
  return row?.push_public_key && row.push_private_key
    ? { publicKey: row.push_public_key, privateKey: row.push_private_key }
    : undefined
}

export function keepVapidKeys(sql: SqlStorage, keys: VapidKeys): VapidKeys {
  sql.exec(
    'UPDATE room SET push_public_key = ?, push_private_key = ? WHERE push_public_key IS NULL',
    keys.publicKey,
    keys.privateKey,
  )
  return readVapidKeys(sql) ?? keys
}

export function readPushToken(sql: SqlStorage, audience: string, now: number): string | undefined {
  return sql.exec<{ header: string }>(
    'SELECT header FROM push_tokens WHERE audience = ? AND issued_at BETWEEN ? AND ?',
    audience,
    now - PUSH_TOKEN_REUSE,
    now,
  ).toArray()[0]?.header
}

export function savePushToken(sql: SqlStorage, audience: string, header: string, now: number): void {
  sql.exec('INSERT OR REPLACE INTO push_tokens (audience, header, issued_at) VALUES (?, ?, ?)', audience, header, now)
}

export function saveSubscription(sql: SqlStorage, passId: number, origin: string, input: SavePushRequest): boolean {
  const known = sql.exec<{ pass_id: number, gone: number }>('SELECT pass_id, gone FROM push_subscriptions WHERE endpoint = ?', input.endpoint).toArray()[0]
  if (known?.gone === 1)
    return false
  if (known && known.pass_id !== passId)
    sql.exec('DELETE FROM push_subscriptions WHERE endpoint = ?', input.endpoint)
  sql.exec(
    `INSERT INTO push_subscriptions (pass_id, endpoint, p256dh, auth, origin, fallback, notified_seq)
     VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(seq), 0) FROM messages))
     ON CONFLICT (pass_id) DO UPDATE SET
       endpoint = excluded.endpoint,
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       origin = excluded.origin,
       fallback = excluded.fallback,
       attempts = 0,
       retry_at = NULL,
       gone = 0`,
    passId,
    input.endpoint,
    input.p256dh,
    input.auth,
    origin,
    input.fallback,
  )
  return true
}

export function removeSubscription(sql: SqlStorage, passId: number): void {
  sql.exec('DELETE FROM push_subscriptions WHERE pass_id = ?', passId)
}

export function pushAudience(sql: SqlStorage, sender: string): string[] {
  return sql.exec<{ user_id: string }>(
    `SELECT DISTINCT passes.user_id FROM push_subscriptions JOIN passes ON passes.id = push_subscriptions.pass_id
     WHERE push_subscriptions.gone = 0 AND passes.user_id <> ?`,
    sender,
  ).toArray().map(row => row.user_id)
}

export function savePreview(sql: SqlStorage, seq: number, body: string): void {
  sql.exec('INSERT INTO previews (seq, body) VALUES (?, ?)', seq, body)
}

export function clearPreviews(sql: SqlStorage): void {
  sql.exec('DELETE FROM previews')
}

export function waitingPushes(sql: SqlStorage, activeSince: number): WaitingPush[] {
  return sql.exec<{ pass_id: number, endpoint: string, user_id: string, seq: number, since: number }>(
    `SELECT push_subscriptions.pass_id, push_subscriptions.endpoint, users.id AS user_id, MAX(messages.seq) AS seq, MIN(messages.sent_at) AS since
     FROM push_subscriptions
     CROSS JOIN passes ON passes.id = push_subscriptions.pass_id
     CROSS JOIN users ON users.id = passes.user_id
     CROSS JOIN messages ON ${UNANNOUNCED}
     WHERE push_subscriptions.gone = 0 AND push_subscriptions.retry_at IS NULL
       AND users.status = 'active' AND passes.last_used_at > ?
     GROUP BY push_subscriptions.pass_id`,
    activeSince,
  ).toArray().map(row => ({
    passId: row.pass_id,
    endpoint: row.endpoint,
    userId: row.user_id,
    seq: row.seq,
    since: row.since,
  }))
}

export function composePush(sql: SqlStorage, { passId, endpoint, seq }: WaitingPush): ComposedPush | undefined {
  const row = sql.exec<{
    p256dh: string
    auth: string
    origin: string
    fallback: string
    reader: string
    id: string
    kind: string
    sent_at: number
    sender: string | null
    name: string | null
    display_name: string | null
    preview: string | null
  }>(
    `SELECT push_subscriptions.p256dh, push_subscriptions.auth, push_subscriptions.origin, push_subscriptions.fallback,
       users.id AS reader, messages.id, messages.kind, messages.sent_at, messages.sender,
       senders.name, senders.display_name, previews.body AS preview
     FROM push_subscriptions
     JOIN passes ON passes.id = push_subscriptions.pass_id
     JOIN users ON users.id = passes.user_id
     JOIN messages ON messages.seq = ?2 AND ${UNANNOUNCED}
     LEFT JOIN users AS senders ON senders.id = messages.sender
     LEFT JOIN previews ON previews.seq = messages.seq
     WHERE push_subscriptions.pass_id = ?1 AND push_subscriptions.endpoint = ?3`,
    passId,
    seq,
    endpoint,
  ).toArray()[0]
  if (!row)
    return undefined
  const room = sql.exec<{ id: string, name: string }>('SELECT id, name FROM room').one()
  const unread = unreadCount(sql, row.reader, UNREAD_LIMIT)
  const subject = {
    roomId: room.id,
    id: row.id,
    sentAt: row.sent_at,
    unread,
  }
  const data: PushData = row.sender === null
    ? {
        ...subject,
        kind: row.kind as DeletionNotice,
        preview: null,
        sender: null,
      }
    : {
        ...subject,
        kind: row.kind as ContentKind,
        preview: row.preview,
        sender: { userId: row.sender, name: row.name ?? '', displayName: row.display_name },
      }
  return {
    target: { endpoint, p256dh: row.p256dh, auth: row.auth },
    message: {
      web_push: 8030,
      mutable: true,
      app_badge: unread,
      notification: {
        title: room.name,
        body: row.fallback,
        navigate: `${row.origin}/`,
        data,
      },
    },
  }
}

export function settlePush(sql: SqlStorage, { passId, endpoint, seq }: WaitingPush, outcome: PushOutcome, now: number): void {
  if (outcome.kind === 'gone') {
    sql.exec('UPDATE push_subscriptions SET gone = 1 WHERE pass_id = ? AND endpoint = ?', passId, endpoint)
    return
  }
  if (outcome.kind === 'later') {
    const attempts = sql.exec<{ attempts: number }>('SELECT attempts FROM push_subscriptions WHERE pass_id = ? AND endpoint = ?', passId, endpoint).toArray()[0]?.attempts ?? 0
    const kind = sql.exec<{ kind: string }>('SELECT kind FROM messages WHERE seq = ?', seq).toArray()[0]?.kind ?? ''
    const delay = PUSH_RETRY_DELAYS[attempts] ?? (isDeletionNotice(kind)
      ? NOTICE_RETRY_DELAY
      : undefined)
    if (delay !== undefined) {
      sql.exec(
        'UPDATE push_subscriptions SET attempts = attempts + 1, retry_at = ? WHERE pass_id = ? AND endpoint = ?',
        now + Math.max(delay, outcome.after),
        passId,
        endpoint,
      )
      return
    }
  }
  sql.exec(
    'UPDATE push_subscriptions SET notified_seq = MAX(notified_seq, ?), attempts = 0, retry_at = NULL WHERE pass_id = ? AND endpoint = ?',
    seq,
    passId,
    endpoint,
  )
}

export function forgetAttempts(sql: SqlStorage, waiting: WaitingPush[]): void {
  sql.exec(
    `UPDATE push_subscriptions SET attempts = 0
     WHERE attempts > 0 AND retry_at IS NULL AND pass_id NOT IN (SELECT value FROM json_each(?))`,
    JSON.stringify(waiting.map(push => push.passId)),
  )
}

export function releaseRetries(sql: SqlStorage, now: number): void {
  sql.exec('UPDATE push_subscriptions SET retry_at = NULL WHERE retry_at <= ?', now)
}

export function nextRetry(sql: SqlStorage): number | undefined {
  return sql.exec<{ at: number | null }>('SELECT MIN(retry_at) AS at FROM push_subscriptions WHERE gone = 0').one().at ?? undefined
}
