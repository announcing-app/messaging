export function logProblem(what: string, error: unknown): void {
  console.error(`${what}: ${String(error)}`, error)
}
