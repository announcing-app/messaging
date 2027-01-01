import { m } from '../paraglide/messages.js'
import { getLocale } from '../paraglide/runtime.js'

const SYSTEMS: Record<string, string> = {
  ios: 'iOS',
  android: 'Android',
  windows: 'Windows',
  macos: 'macOS',
  chromeos: 'ChromeOS',
  linux: 'Linux',
}

const BROWSERS: Record<string, string> = {
  edge: 'Edge',
  samsung: 'Samsung Internet',
  firefox: 'Firefox',
  chrome: 'Chrome',
  safari: 'Safari',
}

export function deviceLabel(device: string): string {
  const [system = '', browser = ''] = device.split('/')
  const names = [SYSTEMS[system], BROWSERS[browser]].filter(name => name !== undefined)
  return names.length > 0
    ? names.join(' · ')
    : m.device_other()
}

export function formatDate(time: number): string {
  return new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium' }).format(time)
}
