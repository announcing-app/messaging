export const TURNSTILE_TIMEOUT = 5000
export const TURNSTILE_TOKEN_MAX_LENGTH = 2048

export async function passesTurnstile(input: {
  url: string
  secret: string
  token: string
  address: string | undefined
}): Promise<boolean> {
  const response = await fetch(input.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      secret: input.secret,
      response: input.token,
      remoteip: input.address,
    }),
    signal: AbortSignal.timeout(TURNSTILE_TIMEOUT),
  })
  const result: unknown = await response.json()
  return typeof result === 'object' && result !== null && 'success' in result && result.success === true
}
