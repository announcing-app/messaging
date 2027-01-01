import type { Site } from '../shared/site.ts'

export async function fetchSite(): Promise<Site> {
  const response = await fetch('/api/site')
  if (!response.ok && response.status !== 404)
    throw new Error(`Unexpected status ${response.status}`)
  return await response.json() as Site
}
