import type { LegalLinks } from './api.ts'
import type { StorageUse } from './images.ts'

export const CREATION_MODES = ['open', 'code'] as const
export type CreationMode = typeof CREATION_MODES[number]

export const CODE_PATTERN = /^[\w-]{22}$/
export const CODE_NOTE_MAX_LENGTH = 100
export const CODE_USES_MAX = 10_000
export const NO_SUCH_ROOM = 'There is no such room.'
export const COMMAND_LIFETIME = 120_000
export const CAPACITY_MIN = 1_000_000
export const CAPACITY_MAX = 5_000_000_000

export interface RoomOverview {
  createdAt: number
  ready: boolean
  members: { active: number, invited: number, suspended: number }
  storage: StorageUse
  lastWrittenAt: number | null
  next: { act: 'delete' | 'notify', at: number }
}

export interface RoomReport extends RoomOverview {
  id: string
  alias: string | null
  location: string | null
}

export interface ServiceReport {
  rooms: number
  today: number
  creation: CreationMode
  roomsPerDay: number
  roomsPerAddress: number
  challenge: boolean
  alerts: boolean
  legal: LegalLinks
}

export interface CodeReport {
  id: number
  note: string
  usesLeft: number
  createdAt: number
  expiresAt: number
}

export type OperatorCommand =
  | { do: 'status' }
  | { do: 'show', room: string }
  | { do: 'delete', room: string }
  | { do: 'alias', room: string, alias: string | null }
  | { do: 'capacity', room: string, capacity: number }
  | { do: 'creation', mode: CreationMode }
  | { do: 'limits', roomsPerDay?: number, roomsPerAddress?: number }
  | { do: 'issue', hash: string, uses: number, expiresAt: number, note: string }
  | { do: 'codes' }
  | { do: 'revoke', id: number }
  | { do: 'challenge', keys: { site: string, secret: string } | null }
  | { do: 'alerts', url: string | null }
  | { do: 'legal', links: LegalLinks }

export type OperatorResult =
  | { ok: true, value: unknown }
  | { ok: false, error: string }
