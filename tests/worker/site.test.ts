import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

describe('gET /api/site', () => {
  it('identifies the base domain', async () => {
    const response = await exports.default.fetch('http://app.localhost/api/site')
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual({
      kind: 'base',
      location: 'apac',
      creation: { code: false, challenge: null },
    })
  })

  it('rejects hosts outside the base domain', async () => {
    for (const host of ['example.com', 'a.b.app.localhost', 'evilapp.localhost']) {
      const response = await exports.default.fetch(`http://${host}/api/site`)
      expect(response.status, host).toBe(404)
      expect(await response.json(), host).toEqual({ kind: 'none' })
    }
  })

  it('answers unknown API paths with JSON', async () => {
    const response = await exports.default.fetch('http://app.localhost/api/unknown')
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'not_found' })
  })
})
