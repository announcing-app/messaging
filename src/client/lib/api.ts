import type { ApiErrorCode } from '../../shared/api.ts'

export class ApiError extends Error {
  override readonly name = 'ApiError'
  readonly status: number
  readonly code: ApiErrorCode | undefined
  readonly remaining: number | undefined

  constructor(status: number, code: ApiErrorCode | undefined, remaining?: number) {
    super(`Request failed with ${status}${code
      ? ` (${code})`
      : ''}`)
    this.status = status
    this.code = code
    this.remaining = remaining
  }
}

export function errorCode(error: unknown): ApiErrorCode | undefined {
  return error instanceof ApiError
    ? error.code
    : undefined
}

async function read(response: Response): Promise<unknown> {
  try {
    return await response.json()
  }
  catch {
    return undefined
  }
}

async function failure(response: Response): Promise<ApiError> {
  const data = await read(response)
  const code = typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string'
    ? data.error as ApiErrorCode
    : undefined
  const remaining = typeof data === 'object' && data !== null && 'remaining' in data && typeof data.remaining === 'number'
    ? data.remaining
    : undefined
  return new ApiError(response.status, code, remaining)
}

async function send<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init)
  if (!response.ok)
    throw await failure(response)
  return await read(response) as T
}

export async function get<T>(path: string): Promise<T> {
  return await send<T>(path)
}

export async function post<T>(path: string, body: unknown = {}): Promise<T> {
  return await send<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export async function postForm<T>(path: string, form: FormData, signal: AbortSignal): Promise<T> {
  return await send<T>(path, { method: 'POST', body: form, signal })
}

export async function getBytes(path: string): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(path)
  if (!response.ok)
    throw await failure(response)
  return new Uint8Array(await response.arrayBuffer())
}
