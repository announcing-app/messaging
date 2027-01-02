const SIZE_OF_ONE = 5000

export function costOf(length: number): number {
  return Math.max(1, Math.ceil(length / SIZE_OF_ONE))
}

export class Budget {
  readonly #burst: number
  readonly #perSecond: number
  readonly #members = new Map<string, { left: number, at: number }>()

  constructor(burst: number, perSecond: number) {
    this.#burst = burst
    this.#perSecond = perSecond
  }

  spend(userId: string, cost: number, now: number): boolean {
    const left = this.#left(userId, now)
    const affordable = left >= cost
    this.#members.set(userId, {
      left: affordable
        ? left - cost
        : left,
      at: now,
    })
    return affordable
  }

  charge(userId: string, cost: number, now: number): void {
    this.#members.set(userId, { left: this.#left(userId, now) - cost, at: now })
  }

  #left(userId: string, now: number): number {
    const known = this.#members.get(userId)
    const earned = known
      ? Math.max(0, now - known.at) / 1000 * this.#perSecond
      : 0
    return Math.min(this.#burst, (known?.left ?? this.#burst) + earned)
  }
}
