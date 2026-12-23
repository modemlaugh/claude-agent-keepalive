import { describe, expect, test } from 'claude-code/testing'
import { atStart, reminderOf } from '../hooks/core/reminder'

const N = Date.UTC(2026, 11, 22, 12)
const D = 86_400_000

describe('When the reminder shows', () => {
  test('an audit is due when there was none', () => {
    for (const value of [undefined, {}]) expect(atStart(value, N)).toEqual({ isShown: true, write: { shownAt: N } })
  })
  test('it is due from the chosen number of days on, not before', () => {
    for (const auditAt of [N - 29 * D, N - 30 * D + 1]) expect(atStart({ auditAt }, N)).toEqual({ isShown: false })
    for (const auditAt of [N - 30 * D, N - 31 * D])
      expect(atStart({ auditAt }, N)).toEqual({ isShown: true, write: { auditAt, shownAt: N } })
  })
  test("the number of days is the user's", () => {
    for (const days of [1, 365]) {
      expect(atStart({ days, auditAt: N - days * D + 1 }, N)).toEqual({ isShown: false })
      expect(atStart({ days, auditAt: N - days * D }, N)).toEqual({ isShown: true, write: { days, auditAt: N - days * D, shownAt: N } })
    }
  })
  test('it shows at most once in 24 hours', () => {
    expect(atStart({ shownAt: N - D + 1 }, N)).toEqual({ isShown: false })
    expect(atStart({ shownAt: N - D }, N)).toEqual({ isShown: true, write: { shownAt: N } })
  })
  test('it never shows when it is off', () => {
    expect(atStart({ isOn: false }, N)).toEqual({ isShown: false })
    expect(atStart({ isOn: false, auditAt: N - 400 * D }, N)).toEqual({ isShown: false })
  })
  test('a pop-up keeps the other values', () => {
    expect(atStart({ auditAt: N - 40 * D, days: 7, isOn: true }, N)).toEqual({
      isShown: true, write: { auditAt: N - 40 * D, shownAt: N, days: 7, isOn: true },
    })
  })
  test('a value that is not valid counts as not set, each for itself', () => {
    for (const value of [null, 7, 'x', [1], undefined]) expect(reminderOf(value, N)).toEqual({})
    for (const field of ['auditAt', 'shownAt']) {
      for (const value of ['2026', -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, null, true])
        expect(reminderOf({ [field]: value, days: 7, isOn: false }, N)).toEqual({ days: 7, isOn: false })
      for (const value of [0, N, Number.MAX_SAFE_INTEGER])
        expect(reminderOf({ [field]: value }, N)).toEqual({ [field]: Math.min(value, N) })
    }
    for (const days of [0, 366, 1.5, '7', NaN, Infinity, null, true])
      expect(reminderOf({ auditAt: 1, days, isOn: false }, N)).toEqual({ auditAt: 1, isOn: false })
    for (const isOn of ['off', 0, null, undefined])
      expect(reminderOf({ auditAt: 1, days: 7, isOn }, N)).toEqual({ auditAt: 1, days: 7 })
    expect(reminderOf({ days: 1, isOn: true, shownAt: 0 }, N)).toEqual({ days: 1, isOn: true, shownAt: 0 })
    expect(reminderOf({ days: 365 }, N)).toEqual({ days: 365 })
  })
  test('a date in the future counts as now', () => {
    expect(reminderOf({ auditAt: N + D, shownAt: N + 5 * D }, N)).toEqual({ auditAt: N, shownAt: N })
  })
  test('a future audit date is mended at the start so the days count from then on', () => {
    const result = atStart({ auditAt: N + 900 * D }, N)
    expect(result).toEqual({ isShown: false, write: { auditAt: N } })
    expect(atStart(result.write, N + 30 * D)).toEqual({ isShown: true, write: { auditAt: N, shownAt: N + 30 * D } })
  })
  test('a future pop-up date is mended at the start', () => {
    const result = atStart({ shownAt: N + 900 * D }, N)
    expect(result).toEqual({ isShown: false, write: { shownAt: N } })
    expect(atStart(result.write, N + D)).toEqual({ isShown: true, write: { shownAt: N + D } })
    expect(atStart({ isOn: false, shownAt: N + D }, N)).toEqual({ isShown: false, write: { isOn: false, shownAt: N } })
  })
  test('a field that nobody knows is not kept', () => {
    expect(atStart({ auditAt: N - 40 * D, text: 'x' }, N)).toEqual({ isShown: true, write: { auditAt: N - 40 * D, shownAt: N } })
  })
})
