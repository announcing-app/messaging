import type { SiteResponse } from '../shared/api.ts'
import { ApiError } from './lib/api.ts'

export async function fetchSite(): Promise<SiteResponse> {
  const response = await fetch('/api/site')
  if (!response.ok && response.status !== 404)
    throw new ApiError(response.status, undefined)
  return await response.json() as SiteResponse
}

export function samePage(origin: string): string {
  return `${origin}${location.pathname}${location.search}${location.hash}`
}

export function roomUrl(roomId: string, baseDomain: string): string {
  const port = location.port
    ? `:${location.port}`
    : ''
  return `${location.protocol}//${roomId}.${baseDomain}${port}/`
}
