import type { BrowserContext } from '@playwright/test'
import type { CreationOptions, RequestOptions, SoftAuthenticator } from './core/index.ts'
import { AuthenticatorError } from './core/index.ts'
import { installSoftAuthenticator } from './page.ts'

type BridgeRequest =
  | { op: 'create', options: CreationOptions }
  | { op: 'get', options: RequestOptions }
  | { op: 'signal', rpId: string, credentialId: string }
  | { op: 'accept', rpId: string, userId: string, allAcceptedCredentialIds: string[] }
  | { op: 'describe', rpId: string, userId: string, name: string, displayName: string }

export interface AttachOptions {
  hybrid?: SoftAuthenticator[]
}

export async function attachAuthenticator(context: BrowserContext, authenticator: SoftAuthenticator, options: AttachOptions = {}): Promise<void> {
  await context.exposeBinding('__softAuthenticator', async ({ frame }, request: BridgeRequest) => {
    const origin = new URL(frame.url()).origin
    try {
      if (request.op === 'signal') {
        authenticator.signalUnknown(request.rpId, request.credentialId)
        return { ok: true }
      }
      if (request.op === 'accept') {
        authenticator.signalAllAccepted(request.rpId, request.userId, request.allAcceptedCredentialIds)
        return { ok: true }
      }
      if (request.op === 'describe') {
        authenticator.signalUserDetails(request.rpId, request.userId, request.name, request.displayName)
        return { ok: true }
      }
      if (request.op === 'create')
        return { ok: true, value: await authenticator.create(origin, request.options) }
      const remote = authenticator.canAnswer(origin, request.options)
        ? undefined
        : options.hybrid?.find(other => other.canAnswer(origin, request.options))
      const value = remote
        ? {
            ...await remote.get(origin, request.options),
            authenticatorAttachment: 'cross-platform',
          }
        : await authenticator.get(origin, request.options)
      return { ok: true, value }
    }
    catch (error) {
      if (error instanceof AuthenticatorError)
        return { ok: false, name: error.name, message: error.message }
      throw error
    }
  })
  await context.addInitScript(installSoftAuthenticator)
}
