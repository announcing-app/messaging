export const LOCAL_BASE_DOMAIN = 'app.localhost'
export const LOCAL_PUSH_HOST = '127.0.0.1'
export const LOCAL_DATABASE_ID = '00000000-0000-4000-8000-000000000001'
export const LOCAL_TURNSTILE_URL = 'http://127.0.0.1:4174/siteverify'

export function isDeployed(mode: string | undefined): boolean {
  return mode === 'staging' || mode === 'production'
}

export function baseDomainFor(mode: string | undefined, configured: string | undefined): string {
  if (!isDeployed(mode))
    return LOCAL_BASE_DOMAIN
  if (!configured)
    throw new Error(`BASE_DOMAIN must be set to build in "${mode}" mode`)
  return configured
}
