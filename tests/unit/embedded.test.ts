import { describe, expect, it } from 'vitest'
import { outsideUrl, wayOutOf } from '../../src/client/lib/embedded.ts'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)'
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 7 Build/AP4A'
const CHROME = 'Chrome/143.0.0.0 Mobile Safari/537.36'

describe('telling a browser from a page inside another app', () => {
  it.each([
    ['Safari on an iPhone', `${IPHONE} Version/18.4 Mobile/15E148 Safari/604.1`],
    ['Chrome on an iPhone', `${IPHONE} CriOS/143.0.0.0 Mobile/15E148 Safari/604.1`],
    ['Chrome on Android', `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) ${CHROME}`],
    ['Samsung Internet', `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 ${CHROME}`],
    ['Firefox on Android', 'Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0'],
    ['Safari on a Mac or an iPad', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15'],
    ['Firefox on a Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0'],
    ['Edge on Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0'],
  ])('leaves %s alone', (_, userAgent) => {
    expect(wayOutOf(userAgent)).toBeUndefined()
  })

  it.each([
    ['LINE on an iPhone', `${IPHONE} Mobile/15E148 Safari Line/15.1.0`, 'line'],
    ['LINE on Android', `${ANDROID}; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 ${CHROME} Line/15.1.0/IAB`, 'line'],
    ['Instagram on an iPhone', `${IPHONE} Mobile/15E148 Instagram 360.0.0.0 (iPhone17,1; iOS 18_4; ja_JP)`, 'manual'],
    ['Instagram on Android', `${ANDROID}; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 ${CHROME} Instagram 360.0.0.0 Android`, 'intent'],
    ['Facebook on an iPhone', `${IPHONE} Mobile/22E240 [FBAN/FBIOS;FBAV/500.0.0;FBDV/iPhone17,1]`, 'manual'],
    ['the Google app on an iPhone', `${IPHONE} GSA/380.0 Mobile/15E148 Safari/604.1`, 'manual'],
    ['another app on an iPhone', `${IPHONE} Mobile/15E148`, 'manual'],
    ['another app on Android', `${ANDROID}; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 ${CHROME}`, 'intent'],
  ])('notices %s', (_, userAgent, way) => {
    expect(wayOutOf(userAgent)).toBe(way)
  })
})

describe('the way out', () => {
  const invite = 'https://k7m2p9xq.example.com/?openExternalBrowser=1#invite=secret_-'

  it('asks LINE for the browser, and differs from the address that is already open', () => {
    expect(outsideUrl('line', 'https://k7m2p9xq.example.com/')).toBe('https://k7m2p9xq.example.com/?openExternalBrowser=1')
    const again = new URL(outsideUrl('line', invite))
    expect(again.searchParams.get('openExternalBrowser')).toBe('1')
    expect(again.search).not.toBe(new URL(invite).search)
    expect(again.hash).toBe('#invite=secret_-')
  })

  it('hands the whole address to Android, the secret after # included', () => {
    expect(outsideUrl('intent', invite)).toBe('intent://k7m2p9xq.example.com/?openExternalBrowser=1#invite=secret_-#Intent;scheme=https;end')
  })
})
