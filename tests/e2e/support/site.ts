import process from 'node:process'
import { LOCAL_BASE_DOMAIN } from '../../../src/shared/local.ts'

export const LOCAL_PORT = Number(process.env.E2E_PORT ?? 4173)
export const DEPLOYED = { tag: '@deployed' }

const external = process.env.E2E_BASE_ORIGIN
const base = new URL(external ?? `http://${LOCAL_BASE_DOMAIN}:${LOCAL_PORT}`)

export const site = {
  external: Boolean(external),
  rpId: base.hostname,
  base: base.origin,
  room(label: string): string {
    return `${base.protocol}//${label}.${base.host}`
  },
}
