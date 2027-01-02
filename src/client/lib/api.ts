import type { ApiErrorCode } from '../../shared/api.ts'

export const ANSWER_TIMEOUT = 60_000
const REPEAT_DELAYS = [500, 1500]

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

interface Speaker {
  roomId: string
  member: string | undefined
  onMoved: () => void
}

let speaker: Speaker | undefined

export function speakFor(roomId: string, onMoved: () => void): void {
  speaker = { roomId, member: undefined, onMoved }
}

export function speakAs(member: string | undefined): void {
  if (speaker)
    speaker.member = member
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  if (speaker) {
    headers.set('X-Room', speaker.roomId)
    if (speaker.member !== undefined)
      headers.set('X-Member', speaker.member)
  }
  const response = await fetch(path, { ...init, headers })
  if (response.ok)
    return response
  const error = await failure(response)
  if (error.code !== 'moved' || !speaker)
    throw error
  speaker.onMoved()
  return await new Promise(() => {})
}

export function wasRefused(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status < 500
}

export function refusedForGood(error: unknown): boolean {
  return wasRefused(error) && error.code !== 'slow_down'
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

async function send<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await request(path, {
    signal: AbortSignal.timeout(ANSWER_TIMEOUT),
    ...init,
  })
  return await response.json() as T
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

export async function postUntilAnswered<T>(path: string, body: unknown): Promise<T> {
  for (const delay of REPEAT_DELAYS) {
    try {
      return await post<T>(path, body)
    }
    catch (error) {
      if (!(error instanceof TypeError))
        throw error
    }
    await new Promise(resolve => setTimeout(resolve, delay))
  }
  return await post<T>(path, body)
}

export async function postForm<T>(path: string, form: FormData, signal: AbortSignal): Promise<T> {
  return await send<T>(path, { method: 'POST', body: form, signal })
}

export async function getBytes(path: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await (await request(path)).arrayBuffer())
}
