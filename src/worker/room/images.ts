import type { ChatMessage } from '../../shared/chat.ts'
import type { ImagesResponse, StoredImage } from '../../shared/images.ts'
import { IMAGE_PAGE_SIZE } from '../../shared/images.ts'
import { insertMessage } from './chat.ts'

export type ImagePart = 'image' | 'thumbnail'

export interface SealedImage {
  id: string
  body: string
  preview: string | undefined
  thumbnail: ArrayBuffer
  image: ArrayBuffer
}

export function insertImage(sql: SqlStorage, input: SealedImage & { sender: string, now: number }): ChatMessage {
  const message = insertMessage(sql, {
    id: input.id,
    sender: input.sender,
    kind: 'image',
    body: input.body,
    now: input.now,
  })
  sql.exec('INSERT INTO images (seq, thumbnail, image) VALUES (?, ?, ?)', message.seq, input.thumbnail, input.image)
  return message
}

export function readImage(sql: SqlStorage, id: string, part: ImagePart): ArrayBuffer | undefined {
  return sql.exec<{ data: ArrayBuffer }>(
    `SELECT images.${part} AS data FROM messages JOIN images ON images.seq = messages.seq WHERE messages.id = ?`,
    id,
  ).toArray()[0]?.data
}

export function imagesBefore(sql: SqlStorage, before: number | undefined): ImagesResponse {
  const rows = sql.exec<{ seq: number, id: string, sender: string, body: string, sent_at: number, size: number }>(
    `SELECT messages.seq, messages.id, messages.sender, messages.body, messages.sent_at,
       length(images.thumbnail) + length(images.image) + length(messages.body) AS size
     FROM images CROSS JOIN messages ON messages.seq = images.seq
     WHERE images.seq < ? ORDER BY images.seq DESC LIMIT ?`,
    before ?? Number.MAX_SAFE_INTEGER,
    IMAGE_PAGE_SIZE + 1,
  ).toArray()
  return {
    images: rows.slice(0, IMAGE_PAGE_SIZE).map((row): StoredImage => ({
      seq: row.seq,
      id: row.id,
      sender: row.sender,
      body: row.body,
      sentAt: row.sent_at,
      size: row.size,
    })),
    more: rows.length > IMAGE_PAGE_SIZE,
  }
}
