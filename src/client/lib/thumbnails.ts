import type { Picture } from './images.ts'
import { SvelteMap } from 'svelte/reactivity'

const CONCURRENT = 4
const KEPT = 150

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

  url(id: string): string | undefined {
    return this.#urls.get(id)
  }

  show(picture: Picture): void {
    const { id } = picture
    this.#shown.set(id, { picture, count: (this.#shown.get(id)?.count ?? 0) + 1 })
    this.#idle.delete(id)
    this.#want(picture)
  }

  hide(id: string): void {
    const shown = this.#shown.get(id)
    if (shown && shown.count > 1) {
      shown.count--
      return
    }
    this.#shown.delete(id)
    this.#waiting.delete(id)
    this.#rest(id)
  }

  retry(): void {
    for (const { picture } of this.#shown.values())
      this.#want(picture)
  }

  put(id: string, thumbnail: Blob): void {
    this.forget(id)
    this.#urls.set(id, URL.createObjectURL(thumbnail))
    this.#rest(id)
  }

  forget(id: string): void {
    this.#waiting.delete(id)
    this.#loading.delete(id)
    this.#idle.delete(id)
    const url = this.#urls.get(id)
    if (url === undefined)
      return
    URL.revokeObjectURL(url)
    this.#urls.delete(id)
  }

  clear(): void {
    this.#waiting.clear()
    this.#loading.clear()
    for (const id of [
      ...this.#urls.keys(),
    ])
      this.forget(id)
  }

  #want(picture: Picture): void {
    if (this.#urls.has(picture.id) || this.#loading.has(picture.id))
      return
    this.#waiting.set(picture.id, picture)
    this.#next()
  }

  #rest(id: string): void {
    if (!this.#urls.has(id) || this.#shown.has(id))
      return
    this.#idle.add(id)
    for (const oldest of this.#idle) {
      if (this.#idle.size <= this.#kept)
        break
      this.forget(oldest)
    }
  }

  #next(): void {
    for (const [id, picture] of this.#waiting) {
      if (this.#loading.size >= CONCURRENT)
        break
      this.#waiting.delete(id)
      void this.#fetch(picture)
    }
  }

  async #fetch(picture: Picture): Promise<void> {
    const { id } = picture
    const turn = Symbol(id)
    this.#loading.set(id, turn)
    let thumbnail: Blob | undefined
    try {
      thumbnail = await this.#load(picture)
    }
    catch {}
    if (this.#loading.get(id) === turn) {
      if (thumbnail)
        this.put(id, thumbnail)
      else
        this.#loading.delete(id)
    }
    this.#next()
  }
}
