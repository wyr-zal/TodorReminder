export interface ReminderRow {
  id: string
  content: string
  remindAt: string
}

/** 选出已到期且时间有效的提醒；无效时间忽略，不阻断其它提醒。 */
export function selectDueReminders(rows: ReminderRow[], nowMs: number): ReminderRow[] {
  return rows.filter(row => {
    const at = Date.parse(row.remindAt)
    return Number.isFinite(at) && at <= nowMs
  })
}
