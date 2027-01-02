import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { paced } from '../../src/client/lib/paced.ts'

describe('a paced call', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs at once, and then no more than once in each interval', () => {
    const run = vi.fn()
    const { call } = paced(1000, run)
    call()
    expect(run).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 30; i++) {
      vi.advanceTimersByTime(100)
      call()
    }
    expect(run).toHaveBeenCalledTimes(4)
    vi.advanceTimersByTime(1000)
    expect(run).toHaveBeenCalledTimes(5)
    vi.advanceTimersByTime(60_000)
    expect(run).toHaveBeenCalledTimes(5)
    call()
    expect(run).toHaveBeenCalledTimes(6)
  })

  it('does not wait when it is flushed, and then does not run again', () => {
    const run = vi.fn()
    const { call, flush } = paced(1000, run)
    flush()
    expect(run).not.toHaveBeenCalled()
    call()
    call()
    flush()
    flush()
    expect(run).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(60_000)
    expect(run).toHaveBeenCalledTimes(2)
  })
})
