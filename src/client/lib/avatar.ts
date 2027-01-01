const COLORS = [
  '#b91c1c',
  '#c2410c',
  '#a16207',
  '#15803d',
  '#0f766e',
  '#0369a1',
  '#1d4ed8',
  '#6d28d9',
  '#a21caf',
  '#be185d',
]

export function initialOf(name: string | undefined): string {
  const [first] = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name?.trim() ?? '')
  return first
    ? first.segment.toLocaleUpperCase()
    : '?'
}

export function colorOf(userId: string): string {
  let hash = 0
  for (const character of userId)
    hash = (hash * 31 + character.codePointAt(0)!) % 1000003
  return COLORS[hash % COLORS.length]!
}
