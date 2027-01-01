import { DurableObject } from 'cloudflare:workers'
import { migrate } from './schema.ts'

export class Room extends DurableObject<Env> {
  readonly #schemaVersion: number

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.#schemaVersion = migrate(ctx.storage)
  }

  schemaVersion(): number {
    return this.#schemaVersion
  }
}
