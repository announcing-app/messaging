import type { BrowserContext } from '@playwright/test'
import type { CreationOptions, RequestOptions, SoftAuthenticator } from './core/index.ts'
import { AuthenticatorError } from './core/index.ts'
import { installSoftAuthenticator } from './page.ts'

type BridgeRequest =
  | { op: 'create', options: CreationOptions }
  | { op: 'get', options: RequestOptions }

export async function attachAuthenticator(context: BrowserContext, authenticator: SoftAuthenticator): Promise<void> {
  await context.exposeBinding('__softAuthenticator', async ({ frame }, request: BridgeRequest) => {
    const origin = new URL(frame.url()).origin
    try {
      const value = request.op === 'create'
        ? await authenticator.create(origin, request.options)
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
