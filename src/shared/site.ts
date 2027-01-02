export type Site =
  | { kind: 'base' }
  | { kind: 'room', label: string }
  | { kind: 'none' }

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export function isLabel(value: string): boolean {
  return LABEL.test(value)
}

export function resolveSite(hostname: string, baseDomain: string): Site {
  const host = hostname.toLowerCase()
  const base = baseDomain.toLowerCase()
  if (host === base)
    return { kind: 'base' }
  if (!host.endsWith(`.${base}`))
    return { kind: 'none' }
  const label = host.slice(0, -(base.length + 1))
  if (!isLabel(label))
    return { kind: 'none' }
  return { kind: 'room', label }
}
