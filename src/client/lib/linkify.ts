export interface TextPart {
  text: string
  href?: string
}

const URL_PATTERN = /https?:\/\/[\w!#$%&()*+,\-./:;=?@[\\\]^`{|}~]+/g
const TRAILING = /[.,!?;:(]+$/
const PAIRS: [string, string][] = [
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
]

function count(text: string, character: string): number {
  return text.split(character).length - 1
}

function trim(candidate: string): string {
  let url = candidate
  for (;;) {
    const before = url
    url = url.replace(TRAILING, '')
    for (const [open, close] of PAIRS) {
      if (url.endsWith(close) && count(url, close) > count(url, open))
        url = url.slice(0, -1)
    }
    if (url === before)
      return url
  }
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
