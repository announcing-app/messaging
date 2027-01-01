import type { ApiErrorCode } from '../../shared/api.ts'

export class ApiError extends Error {
  override readonly name = 'ApiError'
  readonly status: number
  readonly code: ApiErrorCode | undefined

  constructor(status: number, code: ApiErrorCode | undefined) {
    super(`Request failed with ${status}${code
      ? ` (${code})`
      : ''}`)
    this.status = status
    this.code = code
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

export async function post<T>(path: string, body: unknown = {}): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await read(response)
  if (!response.ok) {
    const code = typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string'
      ? data.error as ApiErrorCode
      : undefined
    throw new ApiError(response.status, code)
  }
  return data as T
}
