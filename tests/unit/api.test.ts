import { describe, expect, it } from 'vitest'
import { normalizeRoomName } from '../../src/shared/api.ts'
import { describeDevice } from '../../src/worker/device.ts'

describe('room name', () => {
  it('trims and collapses white space', () => {
    expect(normalizeRoomName('  Family   chat\n')).toBe('Family chat')
    expect(normalizeRoomName('家族\u3000の\u3000部屋')).toBe('家族 の 部屋')
  })

  it('normalizes to NFC', () => {
    expect(normalizeRoomName('Cafe\u0301')).toBe('Café')
  })

  it('counts characters, not UTF-16 units', () => {
    expect(normalizeRoomName('𠮷'.repeat(40))).toBe('𠮷'.repeat(40))
    expect(normalizeRoomName('𠮷'.repeat(41))).toBeUndefined()
    expect(normalizeRoomName('x'.repeat(41))).toBeUndefined()
  })

  it('keeps emoji, also those that this runtime does not know yet', () => {
    expect(normalizeRoomName('👨‍👩‍👧 family')).toBe('👨‍👩‍👧 family')
    expect(normalizeRoomName('\u{1FBFF}')).toBe('\u{1FBFF}')
  })

  it('rejects empty names, control characters and direction overrides', () => {
    for (const name of [
      '',
      ' \t ',
      '\u200B\uFEFF',
      '\u3164\u2800',
      'a\u0000b',
      'a\u0007b',
      'a\u202Eb',
      'a\u2066b',
      'a\uD800b',
      'a\uE000b',
      42,
      null,
      undefined,
      {},
    ])
      expect(normalizeRoomName(name), String(name)).toBeUndefined()
  })
})

describe('device description', () => {
  it('names the system and the browser', () => {
    const cases: [string, string][] = [
      ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1', 'ios/safari'],
      ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1', 'ios/chrome'],
      ['Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36', 'android/chrome'],
      ['Mozilla/5.0 (Linux; Android 16; SM-S931B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36', 'android/samsung'],
      ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0', 'windows/edge'],
      ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15', 'macos/safari'],
      ['Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 'linux/firefox'],
      ['curl/8.0', 'other/other'],
    ]
    for (const [userAgent, expected] of cases)
      expect(describeDevice(userAgent), userAgent).toBe(expected)
    expect(describeDevice(undefined)).toBe('other/other')
  })
})
