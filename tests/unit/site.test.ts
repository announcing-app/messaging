import { describe, expect, it } from 'vitest'
import { resolveSite } from '../../src/shared/site.ts'

describe('resolveSite', () => {
  it('recognizes the base domain', () => {
    expect(resolveSite('example.test', 'example.test')).toEqual({ kind: 'base' })
    expect(resolveSite('EXAMPLE.test', 'example.TEST')).toEqual({ kind: 'base' })
  })

  it('recognizes a direct subdomain as a room', () => {
    expect(resolveSite('k7m2p9xq.example.test', 'example.test')).toEqual({ kind: 'room', label: 'k7m2p9xq' })
    expect(resolveSite('My-Team.example.test', 'example.test')).toEqual({ kind: 'room', label: 'my-team' })
  })

  it('rejects everything else', () => {
    for (const host of [
      'other.test',
      'a.b.example.test',
      'notexample.test',
      'example.test.evil.test',
      '.example.test',
      '-bad.example.test',
      'bad-.example.test',
      'under_score.example.test',
    ]) {
      expect(resolveSite(host, 'example.test'), host).toEqual({ kind: 'none' })
    }
  })
})
