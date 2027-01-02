export interface TextPart {
  text: string
  href?: string
}

const URL_PATTERN = /https?:\/\/[\w!#$%&()*+,\-./:;=?@[\\\]^`{|}~]+/g
const TRAILING = '.,!?;:('
const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
const CLOSING = Object.values(PAIRS)

function trim(candidate: string): string {
  const unmatched = new Map<string, number>()
  function count(character: string, step: 1 | -1) {
    const close = PAIRS[character]
    if (close !== undefined)
      unmatched.set(close, (unmatched.get(close) ?? 0) - step)
    else if (CLOSING.includes(character))
      unmatched.set(character, (unmatched.get(character) ?? 0) + step)
  }
  for (const character of candidate)
    count(character, 1)
  let end = candidate.length
  while (end > 0) {
    const last = candidate[end - 1]!
    if (!TRAILING.includes(last) && (unmatched.get(last) ?? 0) <= 0)
      break
    count(last, -1)
    end--
  }
  return candidate.slice(0, end)
}

function hrefOf(url: string): string | undefined {
  try {
    const parsed = new URL(url)
    return parsed.hostname && (parsed.protocol === 'https:' || parsed.protocol === 'http:')
      ? parsed.href
      : undefined
  }
  catch {
    return undefined
  }
}

export function linkify(text: string): TextPart[] {
  const parts: TextPart[] = []
  let position = 0
  for (const match of text.matchAll(URL_PATTERN)) {
    const url = trim(match[0])
    const href = hrefOf(url)
    if (!href)
      continue
    if (match.index > position) {
      parts.push({
        text: text.slice(position, match.index),
      })
    }
    parts.push({ text: url, href })
    position = match.index + url.length
  }
  if (position < text.length) {
    parts.push({
      text: text.slice(position),
    })
  }
  return parts
}
