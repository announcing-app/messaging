import type { DeletionNotice } from '../../shared/chat.ts'
import { m } from '../paraglide/messages.js'
import { getLocale } from '../paraglide/runtime.js'

const TEXT: Record<DeletionNotice, (input: { date: string }) => string> = {
  unjoined: m.deletion_unjoined,
  idle: m.deletion_idle,
}

export function deletionText(reason: DeletionNotice, at: number): string {
  return TEXT[reason]({
    date: new Intl.DateTimeFormat(getLocale(), { dateStyle: 'long' }).format(at),
  })
}
