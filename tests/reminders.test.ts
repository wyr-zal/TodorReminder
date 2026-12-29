import test from 'node:test'
import assert from 'node:assert/strict'
import { selectDueReminders } from '../src/main/reminders.ts'

test('selectDueReminders returns due items in order and skips future or invalid times', () => {
  const now = Date.parse('2026-12-29T10:00:00.000Z')
  const rows = [
    { id: 'future', content: 'f', remindAt: '2026-12-29T10:00:01.000Z' },
    { id: 'bad', content: 'b', remindAt: 'not-a-date' },
    { id: 'later', content: 'l', remindAt: '2026-12-29T10:00:00.000Z' },
    { id: 'earlier', content: 'e', remindAt: '2026-12-29T09:00:00.000Z' }
  ]
  assert.deepEqual(selectDueReminders(rows, now).map(row => row.id), ['later', 'earlier'])
  assert.deepEqual(selectDueReminders([], now), [])
})
