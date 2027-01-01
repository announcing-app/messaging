import { toBase64Url, utf8 } from '../shared/base64url.ts'

export async function hashToken(token: string): Promise<string> {
  return toBase64Url(await crypto.subtle.digest('SHA-256', utf8(token)))
}
