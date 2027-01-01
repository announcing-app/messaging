export const LOCATIONS = [
  'apac',
  'oc',
  'wnam',
  'enam',
  'sam',
  'weur',
  'eeur',
  'me',
  'afr',
] as const

export type RoomLocation = typeof LOCATIONS[number]

export const DEFAULT_LOCATION: RoomLocation = 'apac'

export interface Place {
  continent?: string
  country?: string
  longitude?: string | number
}

const MIDDLE_EAST = new Set([
  'AE',
  'BH',
  'IL',
  'IQ',
  'IR',
  'JO',
  'KW',
  'LB',
  'OM',
  'PS',
  'QA',
  'SA',
  'SY',
  'TR',
  'YE',
])
const WEST_EAST_AMERICA = -100
const WEST_EAST_EUROPE = 16

export function isLocation(value: unknown): value is RoomLocation {
  return typeof value === 'string' && (LOCATIONS as readonly string[]).includes(value)
}

function longitudeOf(place: Place): number | undefined {
  if (place.longitude === undefined || place.longitude === '')
    return undefined
  const value = Number(place.longitude)
  return Number.isFinite(value)
    ? value
    : undefined
}

export function suggestLocation(place: Place | undefined): RoomLocation {
  if (!place)
    return DEFAULT_LOCATION
  if (place.country && MIDDLE_EAST.has(place.country))
    return 'me'
  const longitude = longitudeOf(place)
  switch (place.continent) {
    case 'AS':
      return 'apac'
    case 'OC':
      return 'oc'
    case 'AF':
      return 'afr'
    case 'SA':
      return 'sam'
    case 'NA':
      return longitude !== undefined && longitude < WEST_EAST_AMERICA
        ? 'wnam'
        : 'enam'
    case 'EU':
      return longitude !== undefined && longitude >= WEST_EAST_EUROPE
        ? 'eeur'
        : 'weur'
    default:
      return DEFAULT_LOCATION
  }
}
