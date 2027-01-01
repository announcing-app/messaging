import { m } from '../paraglide/messages.js'
import { passkeyFailure } from './passkey.ts'

export function passkeyNotice(error: unknown, whenCancelled: string): string {
  const failure = passkeyFailure(error)
  if (failure === 'cancelled')
    return whenCancelled
  return failure === 'unsupported'
    ? m.error_passkeys_missing()
    : m.error_generic()
}
