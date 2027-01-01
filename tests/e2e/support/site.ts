import process from 'node:process'

export const LOCAL_PORT = 4173

const external = process.env.E2E_BASE_ORIGIN
const base = new URL(external ?? `http://app.localhost:${LOCAL_PORT}`)

export const site = {
  external: Boolean(external),
  rpId: base.hostname,
  base: base.origin,
  room(label: string): string {
    return `${base.protocol}//${label}.${base.host}`
  },
}
