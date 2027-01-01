import type { Page } from '@playwright/test'
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import type { CreationOptions, RequestOptions } from '../../support/authenticator/core/index.ts'

export interface PageFailure {
  error: string
}

export interface PageRegistration {
  json: RegistrationResponseJSON
  prf: { enabled?: boolean, first?: string }
  isCredential: boolean
  isAttestation: boolean
}

export interface PageAuthentication {
  json: AuthenticationResponseJSON
  prf: { first?: string }
  isCredential: boolean
  isAssertion: boolean
}

export async function createInPage(page: Page, options: CreationOptions): Promise<PageRegistration | PageFailure> {
  return await page.evaluate(async (json) => {
    const encode = (buffer: ArrayBuffer | undefined): string | undefined => buffer
      ? btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
      : undefined
    try {
      const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(json as PublicKeyCredentialCreationOptionsJSON)
      const credential = await navigator.credentials.create({ publicKey }) as PublicKeyCredential
      const prf = credential.getClientExtensionResults().prf
      return {
        json: credential.toJSON(),
        prf: {
          enabled: prf?.enabled,
          first: encode(prf?.results?.first as ArrayBuffer | undefined),
        },
        isCredential: credential instanceof PublicKeyCredential,
        isAttestation: credential.response instanceof AuthenticatorAttestationResponse,
      }
    }
    catch (error) {
      return { error: (error as Error).name }
    }
  }, options) as PageRegistration | PageFailure
}

export async function getInPage(page: Page, options: RequestOptions): Promise<PageAuthentication | PageFailure> {
  return await page.evaluate(async (json) => {
    const encode = (buffer: ArrayBuffer | undefined): string | undefined => buffer
      ? btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
      : undefined
    try {
      const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(json as PublicKeyCredentialRequestOptionsJSON)
      const credential = await navigator.credentials.get({ publicKey }) as PublicKeyCredential
      const prf = credential.getClientExtensionResults().prf
      return {
        json: credential.toJSON(),
        prf: {
          first: encode(prf?.results?.first as ArrayBuffer | undefined),
        },
        isCredential: credential instanceof PublicKeyCredential,
        isAssertion: credential.response instanceof AuthenticatorAssertionResponse,
      }
    }
    catch (error) {
      return { error: (error as Error).name }
    }
  }, options) as PageAuthentication | PageFailure
}
