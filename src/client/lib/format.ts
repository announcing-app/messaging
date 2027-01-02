import { m } from '../paraglide/messages.js'
import { getLocale } from '../paraglide/runtime.js'

const MEGABYTE = 1_000_000

export const DELIVERY_TOLERANCE = 10 * 60 * 1000

export function formatSize(bytes: number): string {
  const megabytes = bytes > 0
    ? Math.max(bytes / MEGABYTE, 0.1)
    : 0
  return new Intl.NumberFormat(getLocale(), {
    style: 'unit',
    unit: 'megabyte',
    maximumFractionDigits: 1,
  }).format(megabytes)
}

export function formatMoment(at: number): string {
  return new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(at)
}

export function imageLabel(sentAt: number): string {
  return m.image_label({
    date: formatMoment(sentAt),
  })
}
