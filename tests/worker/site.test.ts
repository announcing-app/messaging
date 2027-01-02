import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

describe('gET /api/site', () => {
  it('identifies the base domain', async () => {
    const response = await exports.default.fetch('http://app.localhost/api/site')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      kind: 'base',
      location: 'apac',
      creation: { code: false, challenge: null },
      legal: { terms: null, privacy: null },
    })
  })

  it('rejects hosts outside the base domain', async () => {
    for (const host of ['example.com', 'a.b.app.localhost', 'evilapp.localhost']) {
      const response = await exports.default.fetch(`http://${host}/api/site`)
      expect(response.status, host).toBe(404)
      expect(await response.json(), host).toEqual({ kind: 'none' })
    }
  })

  it('answers in a way that no other site, cache or document can use', async () => {
    for (const path of ['/api/site', '/api/unknown']) {
      const { headers } = await exports.default.fetch(`http://app.localhost${path}`)
      expect(headers.get('Cache-Control'), path).toBe('no-store')
      expect(headers.get('X-Content-Type-Options'), path).toBe('nosniff')
      expect(headers.get('Cross-Origin-Resource-Policy'), path).toBe('same-origin')
      expect(headers.get('Content-Security-Policy'), path).toBe(`default-src 'none'; frame-ancestors 'none'`)
    }
  })

  it('answers unknown API paths with JSON', async () => {
    const response = await exports.default.fetch('http://app.localhost/api/unknown')
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'not_found' })
  })
})
