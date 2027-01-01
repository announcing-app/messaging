const SYSTEMS: readonly (readonly [string, RegExp])[] = [
  ['ios', /iPhone|iPad|iPod/],
  ['android', /Android/],
  ['windows', /Windows/],
  ['macos', /Macintosh|Mac OS X/],
  ['chromeos', /CrOS/],
  ['linux', /Linux/],
]

const BROWSERS: readonly (readonly [string, RegExp])[] = [
  ['edge', /Edg(?:e|A|iOS)?\//],
  ['samsung', /SamsungBrowser\//],
  ['firefox', /Firefox\/|FxiOS\//],
  ['chrome', /Chrome\/|CriOS\//],
  ['safari', /Safari\//],
]

function match(table: readonly (readonly [string, RegExp])[], userAgent: string): string {
  return table.find(([, pattern]) => pattern.test(userAgent))?.[0] ?? 'other'
}

export function describeDevice(userAgent: string | undefined): string {
  const value = userAgent ?? ''
  return `${match(SYSTEMS, value)}/${match(BROWSERS, value)}`
}
