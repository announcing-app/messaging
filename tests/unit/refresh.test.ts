import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isOutdated, refresh } from '../../src/client/lib/refresh.ts'

describe('moving on to a new version', () => {
  const reload = vi.fn()

  beforeEach(() => {
    const kept = new Map<string, string>()
    vi.useFakeTimers()
    vi.stubGlobal('location', { reload })
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
    })
  })

  afterEach(() => {
    reload.mockReset()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('is needed when the room runs another version than the page', () => {
    expect(isOutdated('test')).toBe(false)
    expect(isOutdated('another')).toBe(true)
  })

  it('loads the page once, and tries again only after ten minutes', () => {
    refresh()
    refresh()
    expect(reload).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(9 * 60 * 1000)
    refresh()
    expect(reload).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60 * 1000)
    refresh()
    expect(reload).toHaveBeenCalledTimes(2)
  })
})
