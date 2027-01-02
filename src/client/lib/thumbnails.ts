import type { Picture } from './images.ts'
import { SvelteMap } from 'svelte/reactivity'

const CONCURRENT = 4
const KEPT = 150

type Subject = Pick<Picture, 'id' | 'sender'>

function keyOf({ sender, id }: Subject): string {
  return `${sender}.${id}`
}

export class Thumbnails {
  readonly #load: (picture: Picture) => Promise<Blob>
  readonly #kept: number
  readonly #urls = new SvelteMap<string, string>()
  readonly #shown = new Map<string, { picture: Picture, count: number }>()
  readonly #idle = new Set<string>()
  readonly #waiting = new Map<string, Picture>()
  readonly #loading = new Map<string, symbol>()

  constructor(load: (picture: Picture) => Promise<Blob>, kept = KEPT) {
    this.#load = load
    this.#kept = kept
  }

  url(picture: Subject): string | undefined {
    return this.#urls.get(keyOf(picture))
  }

  show(picture: Picture): void {
    const key = keyOf(picture)
    this.#shown.set(key, { picture, count: (this.#shown.get(key)?.count ?? 0) + 1 })
    this.#idle.delete(key)
    this.#want(picture)
  }

  hide(picture: Subject): void {
    const key = keyOf(picture)
    const shown = this.#shown.get(key)
    if (shown && shown.count > 1) {
      shown.count--
      return
    }
    this.#shown.delete(key)
    this.#waiting.delete(key)
    this.#rest(key)
  }

  retry(): void {
    for (const { picture } of this.#shown.values())
      this.#want(picture)
  }

  put(picture: Subject, thumbnail: Blob): void {
    this.forget(picture)
    const key = keyOf(picture)
    this.#urls.set(key, URL.createObjectURL(thumbnail))
    this.#rest(key)
  }

  forget(picture: Subject): void {
    this.#drop(keyOf(picture))
  }

  clear(): void {
    this.#waiting.clear()
    this.#loading.clear()
    for (const key of [
      ...this.#urls.keys(),
    ])
      this.#drop(key)
  }

  #drop(key: string): void {
    this.#waiting.delete(key)
    this.#loading.delete(key)
    this.#idle.delete(key)
    const url = this.#urls.get(key)
    if (url === undefined)
      return
    URL.revokeObjectURL(url)
    this.#urls.delete(key)
  }

  #want(picture: Picture): void {
    const key = keyOf(picture)
    if (this.#urls.has(key) || this.#loading.has(key))
      return
    this.#waiting.set(key, picture)
    this.#next()
  }

  #rest(key: string): void {
    if (!this.#urls.has(key) || this.#shown.has(key))
      return
    this.#idle.add(key)
    for (const oldest of this.#idle) {
      if (this.#idle.size <= this.#kept)
        break
      this.#drop(oldest)
    }
  }

  #next(): void {
    for (const [key, picture] of this.#waiting) {
      if (this.#loading.size >= CONCURRENT)
        break
      this.#waiting.delete(key)
      void this.#fetch(picture)
    }
  }

  async #fetch(picture: Picture): Promise<void> {
    const key = keyOf(picture)
    const turn = Symbol(key)
    this.#loading.set(key, turn)
    let thumbnail: Blob | undefined
    try {
      thumbnail = await this.#load(picture)
    }
    catch {}
    if (this.#loading.get(key) === turn) {
      if (thumbnail)
        this.put(picture, thumbnail)
      else
        this.#loading.delete(key)
    }
    this.#next()
  }
}
