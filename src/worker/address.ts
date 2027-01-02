import { fromBase64Url, toBase64Url, utf8 } from '../shared/base64url.ts'

const HOME_GROUPS = 4
const SITE_GROUPS = 3

function groupsOf(address: string): string[] {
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
  ].map(group => group.replace(/^0+(?=.)/, ''))
}

export function networksOf(address: string | undefined): string[] {
  if (address === undefined)
    return []
  if (!address.includes(':'))
    return [address]
  const groups = groupsOf(address)
  return [HOME_GROUPS, SITE_GROUPS].map(count => `${groups.slice(0, count).join(':')}::/${count * 16}`)
}

export async function hashNetwork(salt: string, network: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', fromBase64Url(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return toBase64Url(await crypto.subtle.sign('HMAC', key, utf8(network)))
}
