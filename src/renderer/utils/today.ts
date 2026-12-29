const DAY_MS = 86_400_000

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** 本地日历日期 YYYY-MM-DD，用于“今日待办”标记。 */
export function localDateString(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function isMarkedToday(todayOn: string | null | undefined, now: Date = new Date()): boolean {
  return !!todayOn && todayOn === localDateString(now)
}

export function formatReminderTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const hhmm = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const dayDiff = Math.round((startTarget - startToday) / DAY_MS)
  if (dayDiff === 0) return `今天 ${hhmm}`
  if (dayDiff === 1) return `明天 ${hhmm}`
  if (dayDiff === -1) return `昨天 ${hhmm}`
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日 ${hhmm}`
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${hhmm}`
}

export function toDatetimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function fromDatetimeLocalValue(value: string): string | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

export interface ReminderPreset {
  label: string
  iso: string
}

/** 常用提醒时间：1 小时后、今晚 20:00（已过则明天）、明早 09:00。 */
export function reminderPresets(now: Date = new Date()): ReminderPreset[] {
  const oneHourLater = new Date(now.getTime() + 3_600_000)
  const tonight = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 20, 0, 0, 0)
  const tonightRolled = tonight.getTime() <= now.getTime()
  if (tonightRolled) tonight.setDate(tonight.getDate() + 1)
  const tomorrowMorning = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0)
  return [
    { label: '1 小时后', iso: oneHourLater.toISOString() },
    { label: tonightRolled ? '明晚 20:00' : '今晚 20:00', iso: tonight.toISOString() },
    { label: '明早 09:00', iso: tomorrowMorning.toISOString() }
  ]
}
