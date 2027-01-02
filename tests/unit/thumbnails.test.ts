import type { Picture } from '../../src/client/lib/images.ts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Thumbnails } from '../../src/client/lib/thumbnails.ts'

function picture(id: string): Picture {
  return { id, sender: 'a', type: 'image/webp' }
}

describe('thumbnails', () => {
  const alive = new Set<string>()
  const requests = new Map<string, { resolve: (blob: Blob) => void, reject: (error: Error) => void }>()
  const asked: string[] = []
  const load = ({ id }: Picture) => {
    asked.push(id)
    return new Promise<Blob>((resolve, reject) => requests.set(id, { resolve, reject }))
  }
  const settle = async (id: string, failure = false) => {
    const request = requests.get(id)!
    if (failure)
      request.reject(new Error('offline'))
    else
      request.resolve(new Blob([id]))
    await new Promise(resolve => setTimeout(resolve))
  }

  beforeEach(() => {
    let count = 0
    alive.clear()
    requests.clear()
    asked.length = 0
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:${++count}`
      alive.add(url)
      return url
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(url => void alive.delete(url))
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('loads what is shown, a few at a time, and skips what was hidden before its turn', async () => {
    const thumbnails = new Thumbnails(load)
    for (const id of ['1', '2', '3', '4', '5', '6'])
      thumbnails.show(picture(id))
    thumbnails.show(picture('1'))
    expect(asked).toEqual(['1', '2', '3', '4'])
    thumbnails.hide(picture('5'))
    await settle('2')
    expect(thumbnails.url(picture('2'))).toBe('blob:1')
    expect(asked).toEqual(['1', '2', '3', '4', '6'])
    thumbnails.show(picture('2'))
    expect(asked).toHaveLength(5)
  })

  it('keeps a limited number of hidden ones, and lets go of the one hidden longest ago', async () => {
    const thumbnails = new Thumbnails(load, 2)
    for (const id of ['1', '2', '3']) {
      thumbnails.show(picture(id))
      await settle(id)
    }
    thumbnails.show(picture('3'))
    thumbnails.hide(picture('1'))
    thumbnails.hide(picture('2'))
    thumbnails.hide(picture('3'))
    expect(alive.size).toBe(3)
    thumbnails.hide(picture('3'))
    expect(thumbnails.url(picture('1'))).toBeUndefined()
    expect(alive.size).toBe(2)
    thumbnails.show(picture('1'))
    expect(asked).toEqual(['1', '2', '3', '1'])
  })

  it('tries again what could not be loaded, when asked to', async () => {
    const thumbnails = new Thumbnails(load)
    thumbnails.show(picture('1'))
    await settle('1', true)
    expect(thumbnails.url(picture('1'))).toBeUndefined()
    thumbnails.retry()
    expect(asked).toEqual(['1', '1'])
    await settle('1')
    expect(thumbnails.url(picture('1'))).toBe('blob:1')
    thumbnails.retry()
    expect(asked).toHaveLength(2)
  })

  it('shows one that was made here without loading it', () => {
    const thumbnails = new Thumbnails(load)
    thumbnails.put(picture('1'), new Blob(['x']))
    thumbnails.show(picture('1'))
    expect(thumbnails.url(picture('1'))).toBe('blob:1')
    expect(asked).toEqual([])
  })

  it('lets go of everything, and of what arrives afterwards', async () => {
    const thumbnails = new Thumbnails(load)
    thumbnails.show(picture('1'))
    thumbnails.show(picture('2'))
    await settle('1')
    thumbnails.clear()
    await settle('2')
    expect(alive.size).toBe(0)
    expect(thumbnails.url(picture('2'))).toBeUndefined()
  })
})
