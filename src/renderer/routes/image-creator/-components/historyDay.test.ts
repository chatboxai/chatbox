import { describe, expect, it } from 'vitest'
import { formatHistoryDay } from './historyDay'

describe('formatHistoryDay', () => {
  const now = new Date(2026, 9, 20, 15, 30).getTime()

  it('names today and yesterday in the interface language', () => {
    expect(formatHistoryDay(new Date(2026, 9, 20, 0, 5).getTime(), 'en', now)).toBe('Today')
    expect(formatHistoryDay(new Date(2026, 9, 19, 23, 59).getTime(), 'en', now)).toBe('Yesterday')
    expect(formatHistoryDay(new Date(2026, 9, 19, 9, 0).getTime(), 'zh-Hans', now)).toBe('昨天')
  })

  it('shows older days as a date', () => {
    const older = new Date(2026, 9, 17, 12, 0).getTime()
    expect(formatHistoryDay(older, 'en', now)).toBe(new Date(older).toLocaleDateString('en'))
  })
})
