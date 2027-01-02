import type { ContentPush } from '../../shared/push.ts'
import { openPreview } from '../crypto/preview.ts'
import { m } from '../paraglide/messages.js'
import { openName } from './names.ts'

export async function announcementOf(key: CryptoKey, data: ContentPush): Promise<string> {
  const { roomId, id, kind, preview, sender, unread } = data
  const name = await openName(key, roomId, sender) ?? m.chat_a_member()
  let line: string
  if (kind === 'image')
    line = m.push_image({ name })
  else if (kind === 'text' && preview !== null)
    line = m.push_text({ name, text: await openPreview(key, { roomId, sender: sender.userId, id }, preview) })
  else
    throw new TypeError('There is nothing to show')
  return unread > 1
    ? `${line}\n${m.push_unread({ count: unread })}`
    : line
}
