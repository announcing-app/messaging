import { BUILD } from '../../shared/build.ts'

const REFRESHED_AT = 'refreshed-at'
const PAUSE = 10 * 60 * 1000

export function isOutdated(build: string): boolean {
  return build !== BUILD
}

export function refresh(): void {
  const last = Number(sessionStorage.getItem(REFRESHED_AT))
  if (Date.now() - last < PAUSE)
    return
  sessionStorage.setItem(REFRESHED_AT, String(Date.now()))
  location.reload()
}
