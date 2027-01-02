import { fromBase64Url, toBase64Url, utf8 } from '../shared/base64url.ts'

export function networkOf(address: string): string {
  if (!address.includes(':'))
    return address
  const [head = '', tail] = address.toLowerCase().split('::')
  const left = head.split(':').filter(Boolean)
  const right = tail?.split(':').filter(Boolean) ?? []
  const gap = tail === undefined
    ? 0
    : Math.max(0, 8 - left.length - right.length)
  return [
    ...left,
    ...Array.from<string>({ length: gap }).fill('0'),
    ...right,
  ]
    .slice(0, 4)
    .map(group => group.replace(/^0+(?=.)/, ''))
    .join(':')
}

export async function hashNetwork(salt: string, address: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', fromBase64Url(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return toBase64Url(await crypto.subtle.sign('HMAC', key, utf8(networkOf(address))))
}
