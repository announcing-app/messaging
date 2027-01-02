import type { LegalLinks } from '../shared/api.ts'
import type { CreationMode } from '../shared/operator.ts'
import { CREATION_MODES } from '../shared/operator.ts'

export const DEFAULT_ROOMS_PER_DAY = 100
export const DEFAULT_ROOMS_PER_ADDRESS = 10

export interface ChallengeKeys {
  site: string
  secret: string
}

export interface Settings {
  creation: CreationMode
  roomsPerDay: number
  roomsPerAddress: number
  challenge: ChallengeKeys | null
  alerts: string | null
  legal: LegalLinks
}

export type SettingName = 'creation' | 'rooms_per_day' | 'rooms_per_address' | 'challenge' | 'alerts' | 'terms' | 'privacy'

export async function readSettings(db: D1Database): Promise<Settings> {
  const { results } = await db.prepare('SELECT name, value FROM settings').all<{ name: SettingName, value: string }>()
  const values = new Map(results.map(row => [row.name, row.value]))
  const challenge = values.get('challenge')
  return {
    creation: CREATION_MODES.find(mode => mode === values.get('creation')) ?? 'open',
    roomsPerDay: Number(values.get('rooms_per_day') ?? DEFAULT_ROOMS_PER_DAY),
    roomsPerAddress: Number(values.get('rooms_per_address') ?? DEFAULT_ROOMS_PER_ADDRESS),
    challenge: challenge === undefined
      ? null
      : JSON.parse(challenge) as ChallengeKeys,
    alerts: values.get('alerts') ?? null,
    legal: {
      terms: values.get('terms') ?? null,
      privacy: values.get('privacy') ?? null,
    },
  }
}

export async function writeSetting(db: D1Database, name: SettingName, value: string | null): Promise<void> {
  await (value === null
    ? db.prepare('DELETE FROM settings WHERE name = ?').bind(name)
    : db.prepare('INSERT OR REPLACE INTO settings (name, value) VALUES (?, ?)').bind(name, value)).run()
}
