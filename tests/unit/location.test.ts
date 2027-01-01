import { describe, expect, it } from 'vitest'
import { isLocation, LOCATIONS, suggestLocation } from '../../src/shared/location.ts'

describe('room location', () => {
  it('accepts only the listed regions', () => {
    for (const location of LOCATIONS)
      expect(isLocation(location)).toBe(true)
    for (const value of [
      '',
      'APAC',
      'apac-ne',
      'eu',
      7,
      null,
      undefined,
    ])
      expect(isLocation(value), String(value)).toBe(false)
  })

  it('suggests the region nearest to the visitor', () => {
    expect(suggestLocation({ continent: 'AS', country: 'JP', longitude: '139.69' })).toBe('apac')
    expect(suggestLocation({ continent: 'OC', country: 'AU' })).toBe('oc')
    expect(suggestLocation({ continent: 'AF', country: 'KE' })).toBe('afr')
    expect(suggestLocation({ continent: 'SA', country: 'BR' })).toBe('sam')
    expect(suggestLocation({ continent: 'NA', country: 'US', longitude: '-122.4' })).toBe('wnam')
    expect(suggestLocation({ continent: 'NA', country: 'US', longitude: '-74.0' })).toBe('enam')
    expect(suggestLocation({ continent: 'EU', country: 'FR', longitude: '2.35' })).toBe('weur')
    expect(suggestLocation({ continent: 'EU', country: 'PL', longitude: '21.01' })).toBe('eeur')
  })

  it('puts the Middle East before the continent it is listed under', () => {
    expect(suggestLocation({ continent: 'AS', country: 'AE', longitude: '55.3' })).toBe('me')
    expect(suggestLocation({ continent: 'AS', country: 'TR', longitude: '28.9' })).toBe('me')
  })

  it('falls back when the place is unknown or incomplete', () => {
    expect(suggestLocation(undefined)).toBe('apac')
    expect(suggestLocation({})).toBe('apac')
    expect(suggestLocation({ continent: 'AN' })).toBe('apac')
    expect(suggestLocation({ continent: 'NA' })).toBe('enam')
    expect(suggestLocation({ continent: 'NA', longitude: '' })).toBe('enam')
    expect(suggestLocation({ continent: 'EU', longitude: 'east' })).toBe('weur')
  })

  it('always suggests a region that can be chosen', () => {
    for (const continent of [
      'AF',
      'AN',
      'AS',
      'EU',
      'NA',
      'OC',
      'SA',
      'T1',
      '',
    ])
      expect(isLocation(suggestLocation({ continent }))).toBe(true)
  })
})
