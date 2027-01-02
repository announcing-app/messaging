import { describe, expect, it } from 'vitest'
import { linkify } from '../../src/client/lib/linkify.ts'

function links(text: string): string[] {
  return linkify(text).filter(part => part.href).map(part => part.text)
}

describe('links in a message', () => {
  it('keeps the text as it is, in order', () => {
    for (const text of [
      '',
      'hello',
      'a https://example.com/a b\nhttps://example.org c',
      'https://example.com',
      '(https://example.com/x).',
      'http://',
    ])
      expect(linkify(text).map(part => part.text).join(''), text).toBe(text)
    expect(linkify('hello')).toEqual([
      { text: 'hello' },
    ])
    expect(linkify('')).toEqual([])
  })

  it('finds web addresses and leaves the rest alone', () => {
    expect(linkify('Map: https://example.com/maps/trail-1?from=station&to=summit#top here')).toEqual([
      { text: 'Map: ' },
      { text: 'https://example.com/maps/trail-1?from=station&to=summit#top', href: 'https://example.com/maps/trail-1?from=station&to=summit#top' },
      { text: ' here' },
    ])
    expect(links('http://example.com and https://example.org/a')).toEqual(['http://example.com', 'https://example.org/a'])
    expect(links('see example.com or www.example.com')).toEqual([])
    expect(links('mailto:a@example.com ftp://example.com javascript:alert(1)')).toEqual([])
    expect(links('http:// https:// https://?x')).toEqual([])
  })

  it('stops at the punctuation and brackets that end a sentence', () => {
    expect(links('Go to https://example.com/a.')).toEqual(['https://example.com/a'])
    expect(links('Is it https://example.com/a?')).toEqual(['https://example.com/a'])
    expect(links('(see https://example.com/a)')).toEqual(['https://example.com/a'])
    expect(links('(see https://example.com/a).')).toEqual(['https://example.com/a'])
    expect(links('https://en.wikipedia.org/wiki/Fuji_(disambiguation)')).toEqual(['https://en.wikipedia.org/wiki/Fuji_(disambiguation)'])
    expect(links('[https://example.com/a], {https://example.com/b}')).toEqual(['https://example.com/a', 'https://example.com/b'])
    expect(links('"https://example.com/a" <https://example.com/b>')).toEqual(['https://example.com/a', 'https://example.com/b'])
    expect(links('https://example.com/a, https://example.com/b; ok')).toEqual(['https://example.com/a', 'https://example.com/b'])
  })

  it('takes no longer for a message that was made to be slow', () => {
    for (const ending of [')', '(', ')(', '.)', ']})'])
      expect(links(`https://a${ending.repeat(200_000)}`), ending).toEqual(['https://a'])
    expect(links(`https://a${'()'.repeat(100_000)}`)[0]).toHaveLength(200_009)
    expect(links(`https://a/${'('.repeat(100_000)}${')'.repeat(100_000)}`)[0]).toHaveLength(200_010)
  }, 1000)

  it('stops where Japanese text begins', () => {
    expect(links('\u5730\u56F3\u306Fhttps://example.com/map\u306B\u3042\u308A\u307E\u3059\u3002')).toEqual(['https://example.com/map'])
    expect(links('https://example.com/a\u3001https://example.com/b\u3002')).toEqual(['https://example.com/a', 'https://example.com/b'])
    expect(links('\uFF08https://example.com/a\uFF09')).toEqual(['https://example.com/a'])
  })

  it('opens the address that is shown', () => {
    const [part] = linkify('https://EXAMPLE.com/a b')
    expect(part).toEqual({ text: 'https://EXAMPLE.com/a', href: 'https://example.com/a' })
  })
})
