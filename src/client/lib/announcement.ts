import type { ContentPush } from '../../shared/push.ts'
import { openPreview } from '../crypto/preview.ts'
import { m } from '../paraglide/messages.js'
import { DELIVERY_TOLERANCE, formatMoment } from './format.ts'
import { fullName, openNames } from './names.ts'

export async function announcementOf(key: CryptoKey, data: ContentPush): Promise<string> {
  const { roomId, id, kind, preview, sender, unread } = data
  if (preview === null)
    throw new TypeError('There is nothing to show')
  const { text, at } = await openPreview(key, { roomId, sender: sender.userId, id }, preview)
  if (kind !== (text === ''
    ? 'image'
    : 'text')) {
    throw new TypeError('This is not what was sent')
  }
  const name = fullName(await openNames(key, roomId, sender)) ?? m.chat_a_member()
  const lines = [
    kind === 'image'
      ? m.push_image({ name })
      : m.push_text({ name, text }),
  ]
  if (Math.abs(Date.now() - at) > DELIVERY_TOLERANCE) {
    lines.push(m.chat_written({
      date: formatMoment(at),
    }))
  }
  if (unread > 1)
    lines.push(m.push_unread({ count: unread }))
  return lines.join('\n')
}
