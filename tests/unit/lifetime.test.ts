import { describe, expect, it, vi } from 'vitest'
import { deletionText } from '../../src/client/lib/deletion.ts'
import { deletionTime, NOTICE_PERIOD, QUIET_PERIOD } from '../../src/shared/lifetime.ts'

vi.mock('../../src/client/paraglide/messages.js', () => ({
  m: {
    deletion_unjoined: ({ date }: { date: string }) => `unjoined ${date}`,
    deletion_idle: ({ date }: { date: string }) => `idle ${date}`,
  },
}))
vi.mock('../../src/client/paraglide/runtime.js', () => ({
  getLocale: () => 'en',
}))

const DAY = 24 * 60 * 60 * 1000

describe('the lifetime of a room', () => {
  it('is never shorter than what is promised', () => {
    expect(QUIET_PERIOD.unjoined + NOTICE_PERIOD.unjoined).toBe(30 * DAY)
    for (const start of Array.from({ length: 48 }, (_, month) => new Date(Date.UTC(2027, month, 1)))) {
      const warned = start.getTime() + QUIET_PERIOD.idle
      const sixMonths = new Date(start)
      sixMonths.setUTCMonth(sixMonths.getUTCMonth() + 6)
      expect(warned).toBeGreaterThanOrEqual(sixMonths.getTime())
    }
    expect(NOTICE_PERIOD.idle).toBe(31 * DAY)
  })

  it('is told with the date of the deletion', () => {
    const at = deletionTime('idle', new Date(2027, 2, 1, 12).getTime())
    expect(deletionText('idle', at)).toBe('idle April 1, 2027')
    expect(deletionText('unjoined', new Date(2027, 0, 31, 12).getTime())).toBe('unjoined January 31, 2027')
  })
})
