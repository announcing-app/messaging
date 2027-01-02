import { describe, expect, it } from 'vitest'
import { pieces } from '../../src/client/lib/pieces.ts'

const lengths = (text: string) => pieces(text).map(piece => [...piece].length)

describe('a long run of letters', () => {
  it('is cut into pieces that the browser can break into lines quickly', () => {
    const text = `before ${'w'.repeat(5000)} after`
    expect(pieces(text).join('')).toBe(text)
    expect(lengths(text)).toEqual([
      7,
      ...Array.from<number>({ length: 100 }).fill(50),
      6,
    ])
    expect(lengths('\u0445'.repeat(120))).toEqual([50, 50, 20])
    expect(lengths('\uFF57'.repeat(120))).toEqual([50, 50, 20])
  })

  it('cannot be hidden behind characters that do not end it', () => {
    for (const hidden of [
      '\u200B',
      '\u00AD',
      '\u200D',
      '\u200E',
      '\u2060',
      '\uFEFF',
      '\u0301',
      '\u034F',
      '\uFE0F',
      '\u3099',
      '\u00A9',
      '-',
      '\u{E0101}',
    ]) {
      const text = `${'w'.repeat(99)}${hidden}`.repeat(20)
      expect(pieces(text).join('')).toBe(text)
      expect(Math.max(...lengths(text)), hidden).toBeLessThanOrEqual(52)
    }
  })

  it('is cut only between whole characters', () => {
    const accented = 'e\u0301\u0323'.repeat(200)
    for (const piece of pieces(accented))
      expect(piece).toMatch(/^(?:e\u0301\u0323)+$/)
    const eyes = '\u{1F441}\uFE0F\u200D\u{1F5E8}\uFE0F'.repeat(60)
    for (const piece of pieces(eyes))
      expect(piece).toMatch(/^(?:\u{1F441}\uFE0F\u200D\u{1F5E8}\uFE0F)+$/u)
    for (const piece of pieces('\u{1D430}'.repeat(200)))
      expect(piece).toMatch(/^\u{1D430}+$/u)
    expect(Math.max(...lengths('\u0301'.repeat(5000)))).toBe(200)
  })

  it('is the only thing that is cut', () => {
    for (const text of [
      '',
      'See you at 7!',
      'w'.repeat(99),
      'many words '.repeat(400),
      '\u3042'.repeat(5000),
      '\u6F22\u5B57\u304B\u306A\u3001'.repeat(1000),
      '\u{1F44D}\u{1F3FD}'.repeat(2000),
      '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'.repeat(900),
      '\u{1F1EF}\u{1F1F5}'.repeat(1000),
    ])
      expect(pieces(text)).toEqual([text])
  })
})
