const LONG_RUN = /[^\p{White_Space}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Emoji_Presentation}]{100,}/gu
const ATTACHED = /^[\p{M}\p{Cf}]$/u
const JOINER = '\u200D'
const PIECE = 50
const LONGEST_PIECE = 200

function cut(run: string): string[] {
  const result: string[] = []
  let piece = ''
  let length = 0
  let before = ''
  for (const character of run) {
    if (length >= LONGEST_PIECE || (length >= PIECE && before !== JOINER && !ATTACHED.test(character))) {
      result.push(piece)
      piece = ''
      length = 0
    }
    piece += character
    length++
    before = character
  }
  result.push(piece)
  return result
}

export function pieces(text: string): string[] {
  const result: string[] = []
  let position = 0
  for (const { index, 0: run } of text.matchAll(LONG_RUN)) {
    if (index > position)
      result.push(text.slice(position, index))
    result.push(...cut(run))
    position = index + run.length
  }
  if (position < text.length || result.length === 0)
    result.push(text.slice(position))
  return result
}
