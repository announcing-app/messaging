import type { SiteResponse } from '../shared/api.ts'
import { isLabel, resolveSite } from '../shared/site.ts'
import { ANSWER_TIMEOUT, ApiError } from './lib/api.ts'
import { BASE_DOMAIN } from './lib/domain.ts'

function inRoom(): boolean {
  return resolveSite(location.hostname, BASE_DOMAIN).kind === 'room'
}

export async function fetchSite(): Promise<SiteResponse> {
  const response = await fetch('/api/site', {
    signal: AbortSignal.timeout(ANSWER_TIMEOUT),
  })
  if (!response.ok && response.status !== 404)
    throw new ApiError(response.status, undefined)
  const site = await response.json() as SiteResponse
  if (site.kind !== 'none' && (site.kind === 'base') === inRoom())
    throw new TypeError('This is the answer for another address')
  return site
}

export function roomUrl(label: string): string {
  if (!isLabel(label))
    throw new TypeError('This is not the address of a room')
  const port = location.port
    ? `:${location.port}`
    : ''
  return `${location.protocol}//${label}.${BASE_DOMAIN}${port}/`
}

export function thisPageAt(label: string): string {
  const { origin } = new URL(roomUrl(label))
  return `${origin}${location.pathname}${location.search}${location.hash}`
}
