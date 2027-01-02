export type WayOut = 'line' | 'intent' | 'manual'

const LINE = /\bLine\//
const APPS = /FBAN|FBAV|FB_IAB|Instagram|Twitter|MicroMessenger|BytedanceWebview|musical_ly|TikTok|Snapchat|Pinterest|LinkedInApp|KAKAOTALK|YJApp|GSA\//
const ANDROID = /Android/
const ANDROID_WEBVIEW = /; wv\)/
const APPLE = /iPhone|iPad|iPod|Macintosh/
const APPLE_BROWSER = /Safari\/|Chrome\/|Firefox\//

export function wayOutOf(userAgent: string): WayOut | undefined {
  if (LINE.test(userAgent))
    return 'line'
  const app = APPS.test(userAgent)
  if (ANDROID.test(userAgent)) {
    return app || ANDROID_WEBVIEW.test(userAgent)
      ? 'intent'
      : undefined
  }
  return APPLE.test(userAgent) && (app || !APPLE_BROWSER.test(userAgent))
    ? 'manual'
    : undefined
}

export function embeddedWayOut(): WayOut | undefined {
  const installed = ('standalone' in navigator && navigator.standalone === true) || matchMedia('(display-mode: standalone)').matches
  return installed
    ? undefined
    : wayOutOf(navigator.userAgent)
}

export function outsideUrl(way: Exclude<WayOut, 'manual'>, href: string): string {
  const url = new URL(href)
  if (way === 'line') {
    if (url.searchParams.get('openExternalBrowser') === '1')
      url.searchParams.set('again', String(Date.now()))
    url.searchParams.set('openExternalBrowser', '1')
    return url.href
  }
  return `intent://${url.host}${url.pathname}${url.search}${url.hash}#Intent;scheme=${url.protocol.slice(0, -1)};end`
}
