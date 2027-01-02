const LONG_RUN = /[^\s\p{M}\p{Cf}\u2E80-\uDFFF\uF900-\uFFFF\u{10000}-\u{10FFFF}]{100,}/gu
const PIECE = 50

export function pieces(text: string): string[] {
  const result: string[] = []
  let position = 0
  for (const { index, 0: run } of text.matchAll(LONG_RUN)) {
    if (index > position)
      result.push(text.slice(position, index))
    for (let start = 0; start < run.length; start += PIECE)
      result.push(run.slice(start, start + PIECE))
    position = index + run.length
  }
  if (position < text.length || result.length === 0)
    result.push(text.slice(position))
  return result
}
