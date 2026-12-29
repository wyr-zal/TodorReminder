import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatReminderTime,
  fromDatetimeLocalValue,
  isMarkedToday,
  localDateString,
  reminderPresets,
  toDatetimeLocalValue
} from '../src/renderer/utils/today.ts'

test('localDateString and isMarkedToday follow the local calendar day', () => {
  const late = new Date(2026, 11, 29, 23, 59, 0)
  assert.equal(localDateString(late), '2026-12-29')
  assert.equal(isMarkedToday('2026-12-29', late), true)
  assert.equal(isMarkedToday('2026-12-28', late), false)
  assert.equal(isMarkedToday(null, late), false)
  assert.equal(isMarkedToday('', late), false)
  assert.equal(isMarkedToday('2026-12-29', new Date(2026, 11, 30, 0, 0, 1)), false)
})

test('formatReminderTime labels today, tomorrow, yesterday and other dates', () => {
  const now = new Date(2026, 11, 29, 10, 0, 0)
  assert.equal(formatReminderTime(new Date(2026, 11, 29, 18, 30).toISOString(), now), '今天 18:30')
  assert.equal(formatReminderTime(new Date(2026, 11, 30, 9, 5).toISOString(), now), '明天 09:05')
  assert.equal(formatReminderTime(new Date(2026, 11, 28, 8, 0).toISOString(), now), '昨天 08:00')
  assert.equal(formatReminderTime(new Date(2026, 0, 5, 8, 5).toISOString(), now), '1月5日 08:05')
  assert.equal(formatReminderTime(new Date(2027, 0, 5, 8, 5).toISOString(), now), '2027年1月5日 08:05')
  assert.equal(formatReminderTime('bad', now), '')
})

test('datetime-local helpers round-trip local wall clock time', () => {
  const iso = new Date(2026, 11, 29, 18, 30).toISOString()
  assert.equal(toDatetimeLocalValue(iso), '2026-12-29T18:30')
  assert.equal(fromDatetimeLocalValue('2026-12-29T18:30'), iso)
  assert.equal(toDatetimeLocalValue(null), '')
  assert.equal(fromDatetimeLocalValue(''), null)
  assert.equal(fromDatetimeLocalValue('not-a-date'), null)
})

test('reminderPresets offers one hour later, tonight and tomorrow morning', () => {
  const morning = new Date(2026, 11, 29, 10, 0, 0)
  const presets = reminderPresets(morning)
  assert.deepEqual(presets.map(p => p.label), ['1 小时后', '今晚 20:00', '明早 09:00'])
  assert.equal(presets[0].iso, new Date(2026, 11, 29, 11, 0, 0).toISOString())
  assert.equal(presets[1].iso, new Date(2026, 11, 29, 20, 0, 0).toISOString())
  assert.equal(presets[2].iso, new Date(2026, 11, 30, 9, 0, 0).toISOString())

  const evening = new Date(2026, 11, 29, 21, 0, 0)
  const latePresets = reminderPresets(evening)
  assert.equal(latePresets[1].label, '明晚 20:00')
  assert.equal(latePresets[1].iso, new Date(2026, 11, 30, 20, 0, 0).toISOString())
  assert.equal(latePresets[2].iso, new Date(2026, 11, 30, 9, 0, 0).toISOString())
})
