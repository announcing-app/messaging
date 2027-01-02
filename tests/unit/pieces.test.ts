import { describe, expect, it } from 'vitest'
import { pieces } from '../../src/client/lib/pieces.ts'

describe('a long run of letters', () => {
  it('is cut into pieces that the browser can break into lines quickly', () => {
    const cut = pieces(`before ${'w'.repeat(5000)} after`)
    expect(cut.join('')).toBe(`before ${'w'.repeat(5000)} after`)
    expect(cut).toHaveLength(102)
    expect(Math.max(...cut.map(piece => piece.length))).toBe(50)
    expect(pieces('\u0445'.repeat(120)).map(piece => piece.length)).toEqual([50, 50, 20])
  })

  it('is the only thing that is cut', () => {
    for (const text of [
      '',
      'See you at 7!',
      'w'.repeat(99),
      'many words '.repeat(400),
      '\u3042'.repeat(5000),
      '\u{1F44D}\u{1F3FD}'.repeat(2000),
      '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'.repeat(900),
      'e\u0301'.repeat(2000),
    ])
      expect(pieces(text)).toEqual([text])
  })
})
