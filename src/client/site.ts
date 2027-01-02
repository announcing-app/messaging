import type { SiteResponse } from '../shared/api.ts'
import { isLabel } from '../shared/site.ts'
import { ApiError } from './lib/api.ts'

export async function fetchSite(): Promise<SiteResponse> {
  const response = await fetch('/api/site')
  if (!response.ok && response.status !== 404)
    throw new ApiError(response.status, undefined)
  return await response.json() as SiteResponse
}

export function roomUrl(label: string, baseDomain: string): string {
  if (!isLabel(label))
    throw new TypeError('This is not the address of a room')
  const port = location.port
    ? `:${location.port}`
    : ''
  return `${location.protocol}//${label}.${baseDomain}${port}/`
}

export function thisPageAt(label: string): string {
  const baseDomain = location.hostname.split('.').slice(1).join('.')
  const { origin } = new URL(roomUrl(label, baseDomain))
  return `${origin}${location.pathname}${location.search}${location.hash}`
}
