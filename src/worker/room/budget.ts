const BURST = 200
const PER_SECOND = 1

export class Budget {
  readonly #members = new Map<string, { left: number, at: number }>()

  spend(userId: string, cost: number, now: number): boolean {
    const known = this.#members.get(userId)
    const earned = known
      ? Math.max(0, now - known.at) / 1000 * PER_SECOND
      : 0
    const left = Math.min(BURST, (known?.left ?? BURST) + earned)
    const affordable = left >= cost
    this.#members.set(userId, {
      left: affordable
        ? left - cost
        : left,
      at: now,
    })
    return affordable
  }
}
