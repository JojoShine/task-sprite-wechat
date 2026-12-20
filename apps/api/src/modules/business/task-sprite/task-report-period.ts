import type { SpriteReportPeriodType } from '@template/contracts'

/**
 * Asia/Shanghai (China Standard Time) is fixed at UTC+8 with no DST transitions
 * for all modern years. All report boundaries and dispatch windows are computed
 * strictly in Asia/Shanghai calendar time.
 */
export const CST_TIMEZONE = 'Asia/Shanghai'
export const CST_OFFSET_MS = 8 * 60 * 60 * 1000
export const DEFAULT_REPORT_SEND_HOUR_CST = 8
export const DEFAULT_REPORT_CATCHUP_HOURS = 48

export interface CstParts {
  year: number
  month: number // 1-12
  day: number // 1-31
  hour: number // 0-23
  minute: number // 0-59
  second: number // 0-59
  millisecond: number // 0-999
  dayOfWeek: number // 0 (Sunday) - 6 (Saturday)
}

export interface ReportPeriodOptions {
  /** Beijing hour (0-23) after period close when dispatch becomes due. Defaults to 8 (08:00 CST). */
  sendHourCst?: number
  /** Catch-up window in hours after sendAfter during which periodic scans may still dispatch/retry. Defaults to 48. */
  catchUpHours?: number
}

export interface ResolvedReportPeriod {
  periodType: SpriteReportPeriodType
  periodKey: string
  /** UTC Date for period start (00:00:00.000 CST). */
  start: Date
  /** UTC Date for period exclusive end (next period's 00:00:00.000 CST). */
  endExclusive: Date
  /** UTC Date for period inclusive end (23:59:59.999 CST). */
  endInclusive: Date
  /** UTC Date when automatic sending becomes due (period close date at sendHourCst:00:00.000 CST). */
  sendAfter: Date
  /** UTC Date until which periodic catch-up scans consider this period due. */
  catchUpUntil: Date
  /** Beijing calendar start date YYYY-MM-DD. */
  startDay: string
  /** Beijing calendar inclusive end date YYYY-MM-DD. */
  endDay: string
  title: string
  shortType: string
  subject: string
  periodLabel: string
}

const pad2 = (value: number): string => String(value).padStart(2, '0')

export function toCstParts(date: Date): CstParts {
  const shifted = new Date(date.getTime() + CST_OFFSET_MS)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
    millisecond: shifted.getUTCMilliseconds(),
    dayOfWeek: shifted.getUTCDay()
  }
}

export function cstDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  millisecond = 0
): Date {
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond) - CST_OFFSET_MS)
}

export function formatCstDay(date: Date): string {
  const parts = toCstParts(date)
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`
}

export function isTimestampInPeriod(
  iso: string | null | undefined,
  period: Pick<ResolvedReportPeriod, 'start' | 'endExclusive'>
): boolean {
  if (!iso || typeof iso !== 'string') return false
  const timestamp = Date.parse(iso)
  return Number.isFinite(timestamp) && timestamp >= period.start.getTime() && timestamp < period.endExclusive.getTime()
}

export const REPORT_EMAIL_SUBJECT = 'Task Sprite'

function formatDateRangeLabel(start: CstParts, end: CstParts): string {
  const startText = `${start.year} 年 ${start.month} 月 ${start.day} 日`
  const endText = start.year === end.year
    ? `${end.month} 月 ${end.day} 日`
    : `${end.year} 年 ${end.month} 月 ${end.day} 日`
  return `${startText} – ${endText}`
}

function normalizeOptions(options?: ReportPeriodOptions): { sendHourCst: number; catchUpHours: number } {
  const sendHour = options?.sendHourCst ?? DEFAULT_REPORT_SEND_HOUR_CST
  const catchUpHours = options?.catchUpHours ?? DEFAULT_REPORT_CATCHUP_HOURS
  return {
    sendHourCst: Number.isInteger(sendHour) && sendHour >= 0 && sendHour <= 23 ? sendHour : DEFAULT_REPORT_SEND_HOUR_CST,
    catchUpHours: Number.isFinite(catchUpHours) && catchUpHours > 0 ? catchUpHours : DEFAULT_REPORT_CATCHUP_HOURS
  }
}

/**
 * Resolves the most recently closed complete natural period in Asia/Shanghai (UTC+8):
 * - weekly: previous Monday 00:00:00.000 CST to Sunday 23:59:59.999 CST
 * - monthly: previous calendar month 1st 00:00:00.000 CST to last day 23:59:59.999 CST
 * - yearly: previous calendar year Jan 1 00:00:00.000 CST to Dec 31 23:59:59.999 CST
 */
export function resolvePreviousPeriod(
  periodType: SpriteReportPeriodType,
  now: Date,
  options?: ReportPeriodOptions
): ResolvedReportPeriod {
  const { sendHourCst, catchUpHours } = normalizeOptions(options)
  const parts = toCstParts(now)
  let start: Date
  let endExclusive: Date

  if (periodType === 'weekly') {
    const daysSinceMonday = (parts.dayOfWeek + 6) % 7
    const currentMondayDay = parts.day - daysSinceMonday
    start = cstDate(parts.year, parts.month, currentMondayDay - 7)
    endExclusive = cstDate(parts.year, parts.month, currentMondayDay)
  } else if (periodType === 'monthly') {
    const prevYear = parts.month === 1 ? parts.year - 1 : parts.year
    const prevMonth = parts.month === 1 ? 12 : parts.month - 1
    start = cstDate(prevYear, prevMonth, 1)
    endExclusive = cstDate(parts.year, parts.month, 1)
  } else {
    start = cstDate(parts.year - 1, 1, 1)
    endExclusive = cstDate(parts.year, 1, 1)
  }

  const endInclusive = new Date(endExclusive.getTime() - 1)
  const startParts = toCstParts(start)
  const endParts = toCstParts(endInclusive)
  const closeParts = toCstParts(endExclusive)
  const sendAfter = cstDate(closeParts.year, closeParts.month, closeParts.day, sendHourCst, 0, 0, 0)
  const catchUpUntil = new Date(sendAfter.getTime() + catchUpHours * 60 * 60 * 1000)
  const startDay = formatCstDay(start)
  const endDay = formatCstDay(endInclusive)

  if (periodType === 'weekly') {
    return {
      periodType,
      periodKey: `${startDay}_${endDay}`,
      start,
      endExclusive,
      endInclusive,
      sendAfter,
      catchUpUntil,
      startDay,
      endDay,
      title: '任务周报',
      shortType: '周报',
      subject: REPORT_EMAIL_SUBJECT,
      periodLabel: formatDateRangeLabel(startParts, endParts)
    }
  }

  if (periodType === 'monthly') {
    const periodKey = `${startParts.year}-${pad2(startParts.month)}`
    return {
      periodType,
      periodKey,
      start,
      endExclusive,
      endInclusive,
      sendAfter,
      catchUpUntil,
      startDay,
      endDay,
      title: '任务月报',
      shortType: '月报',
      subject: REPORT_EMAIL_SUBJECT,
      periodLabel: formatDateRangeLabel(startParts, endParts)
    }
  }

  const periodKey = String(startParts.year)
  return {
    periodType,
    periodKey,
    start,
    endExclusive,
    endInclusive,
    sendAfter,
    catchUpUntil,
    startDay,
    endDay,
    title: '任务年报',
    shortType: '年报',
    subject: REPORT_EMAIL_SUBJECT,
    periodLabel: formatDateRangeLabel(startParts, endParts)
  }
}

/**
 * Independently evaluates weekly, monthly, and yearly closed periods against `now`.
 * On overlap dates (e.g. Jan 1 falling on a Monday), all applicable periods are returned.
 */
export function resolveDuePeriods(now: Date, options?: ReportPeriodOptions): ResolvedReportPeriod[] {
  const types: SpriteReportPeriodType[] = ['weekly', 'monthly', 'yearly']
  const nowMs = now.getTime()
  return types
    .map(periodType => resolvePreviousPeriod(periodType, now, options))
    .filter(period => nowMs >= period.sendAfter.getTime() && nowMs < period.catchUpUntil.getTime())
}
