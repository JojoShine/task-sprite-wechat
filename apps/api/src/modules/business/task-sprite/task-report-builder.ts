import type { SpriteTask } from '@template/contracts'
import {
  formatCstDay,
  isTimestampInPeriod,
  REPORT_EMAIL_SUBJECT,
  type ResolvedReportPeriod
} from './task-report-period.js'

export { REPORT_EMAIL_SUBJECT }
export const UNTAGGED_PROJECT_LABEL = '未归项目'
export const DEFAULT_TASK_SPRITE_PUBLIC_URL = 'https://tbtparent.me'

export function resolveTaskSpritePublicUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.TASK_SPRITE_PUBLIC_URL?.trim()
  if (!raw) return DEFAULT_TASK_SPRITE_PUBLIC_URL
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().replace(/\/+$/, '')
    }
  } catch {
    // Fall back to default product URL if env value is malformed.
  }
  return DEFAULT_TASK_SPRITE_PUBLIC_URL
}

export type ReportTaskStatusKey = 'completed' | 'working' | 'waiting' | 'todo'

export interface ReportFollowUpItem {
  id: string
  date: string
  content: string
  createdAt: string
}

export interface ReportTaskItem {
  index: number
  id: string
  title: string
  statusKey: ReportTaskStatusKey
  statusLabel: string
  statusColor: string
  followUps: ReportFollowUpItem[]
}

export interface ReportProjectGroup {
  projectTag: string | null
  label: string
  tasks: ReportTaskItem[]
}

export interface BuiltPeriodReport {
  period: ResolvedReportPeriod
  taskCount: number
  groups: ReportProjectGroup[]
}

export interface RenderedReportEmail {
  subject: string
  html: string
  text: string
}

interface StatusDisplay {
  key: ReportTaskStatusKey
  label: string
  color: string
  rank: number
}

const STATUS_MAP: Record<ReportTaskStatusKey, StatusDisplay> = {
  completed: { key: 'completed', label: '已完成', color: '#315a3b', rank: 0 },
  working: { key: 'working', label: '进行中', color: '#644b23', rank: 1 },
  waiting: { key: 'waiting', label: '等待结果', color: '#635071', rank: 2 },
  todo: { key: 'todo', label: '待办', color: '#586458', rank: 3 }
}

function resolveTaskStatus(task: SpriteTask): StatusDisplay {
  if (task.status === 'completed') return STATUS_MAP.completed
  if (task.inProgress && task.executionState === 'waiting') return STATUS_MAP.waiting
  if (task.inProgress) return STATUS_MAP.working
  return STATUS_MAP.todo
}

function normalizeProjectTag(value: string | null | undefined): string | null {
  const trimmed = (value ?? '').trim()
  return trimmed || null
}

function inPeriodFollowUps(task: SpriteTask, period: ResolvedReportPeriod): ReportFollowUpItem[] {
  return (task.followUps ?? [])
    .filter(item => item && typeof item.content === 'string' && item.content.trim() && isTimestampInPeriod(item.createdAt, period))
    .map(item => ({
      id: item.id,
      date: formatCstDay(new Date(Date.parse(item.createdAt))),
      content: item.content.trim(),
      createdAt: item.createdAt,
      ts: Date.parse(item.createdAt)
    }))
    .sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id))
    .map(({ id, date, content, createdAt }) => ({ id, date, content, createdAt }))
}

/**
 * Selects tasks active in the period ("本期有任务"):
 * 1) createdAt falls in period, OR
 * 2) status === 'completed' and completedAt falls in period, OR
 * 3) has at least one follow-up progress item whose createdAt falls in period.
 *
 * Historical idle tasks matching none of these conditions are excluded.
 */
export function buildPeriodReport(
  tasks: ReadonlyArray<SpriteTask>,
  period: ResolvedReportPeriod
): BuiltPeriodReport | null {
  const grouped = new Map<string | null, Array<{ task: SpriteTask; status: StatusDisplay; followUps: ReportFollowUpItem[] }>>()

  for (const task of tasks) {
    const followUps = inPeriodFollowUps(task, period)
    const createdInPeriod = isTimestampInPeriod(task.createdAt, period)
    const completedInPeriod = task.status === 'completed' && isTimestampInPeriod(task.completedAt, period)
    if (!createdInPeriod && !completedInPeriod && followUps.length === 0) continue

    const key = normalizeProjectTag(task.projectTag)
    const bucket = grouped.get(key)
    const entry = { task, status: resolveTaskStatus(task), followUps }
    if (bucket) bucket.push(entry)
    else grouped.set(key, [entry])
  }

  if (grouped.size === 0) return null

  const namedKeys = Array.from(grouped.keys())
    .filter((key): key is string => key !== null)
    .sort((a, b) => a.localeCompare(b, 'zh-CN'))

  const orderedKeys: Array<string | null> = grouped.has(null) ? [...namedKeys, null] : namedKeys

  let taskCount = 0
  const groups: ReportProjectGroup[] = orderedKeys.map(projectTag => {
    const entries = grouped.get(projectTag)!
    entries.sort((a, b) =>
      a.status.rank - b.status.rank ||
      Date.parse(a.task.createdAt) - Date.parse(b.task.createdAt) ||
      a.task.id.localeCompare(b.task.id)
    )
    const items: ReportTaskItem[] = entries.map((entry, idx) => ({
      index: idx + 1,
      id: entry.task.id,
      title: entry.task.title.trim(),
      statusKey: entry.status.key,
      statusLabel: entry.status.label,
      statusColor: entry.status.color,
      followUps: entry.followUps
    }))
    taskCount += items.length
    return {
      projectTag,
      label: projectTag ?? UNTAGGED_PROJECT_LABEL,
      tasks: items
    }
  })

  return { period, taskCount, groups }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escapeHtmlWithBreaks(value: string): string {
  return escapeHtml(value).replace(/\r?\n/g, '<br>')
}

/**
 * Renders both inline-styled email-safe HTML (no dependency on <style> classes
 * or CSS counters) and a clean plain-text fallback.
 */
export function renderReportEmail(
  report: BuiltPeriodReport,
  options?: { publicUrl?: string }
): RenderedReportEmail {
  const { period, groups } = report
  const fontFamily = `-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',Helvetica,Arial,sans-serif`
  const publicUrl = options?.publicUrl?.trim().replace(/\/+$/, '') || resolveTaskSpritePublicUrl()
  let publicHost = 'tbtparent.me'
  try {
    publicHost = new URL(publicUrl).host || publicHost
  } catch {
    // Keep default display host.
  }
  const footerText = `此邮件由 Task Sprite（${publicUrl}）自动生成。可在小程序「授权与设备 → 汇报邮箱」修改地址或清空停收。`

  const sectionsHtml = groups.map((group, groupIndex) => {
    const isLast = groupIndex === groups.length - 1
    const borderBottom = isLast ? 'border-bottom:0;' : 'border-bottom:1px solid #e4e6da;'

    const tasksHtml = group.tasks.map((task, taskIndex) => {
      const topPadding = taskIndex === 0 ? '0' : '12px'
      const followUpsHtml = task.followUps.length > 0
        ? `<tr>
            <td style="padding:6px 0 0 22px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;border-left:2px solid #dbe4d8;">
                <tr>
                  <td style="padding:2px 0 4px 12px;font-family:${fontFamily};font-size:12px;font-weight:600;color:#576657;line-height:1.5;">任务进展</td>
                </tr>
                ${task.followUps.map(item => `<tr>
                  <td style="padding:2px 0 2px 12px;font-family:${fontFamily};font-size:13px;line-height:1.65;color:#404943;">
                    <span style="color:#586458;font-size:12px;font-variant-numeric:tabular-nums;margin-right:6px;">${escapeHtml(item.date)}</span><span>${escapeHtmlWithBreaks(item.content)}</span>
                  </td>
                </tr>`).join('')}
              </table>
            </td>
          </tr>`
        : ''

      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin-top:${topPadding};">
        <tr>
          <td style="padding:0;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
              <tr>
                <td valign="top" width="24" style="width:24px;padding:1px 4px 0 0;font-family:${fontFamily};font-size:13px;line-height:1.55;color:#586458;font-variant-numeric:tabular-nums;white-space:nowrap;">${task.index}.</td>
                <td valign="top" style="padding:0 10px 0 0;font-family:${fontFamily};font-size:14px;font-weight:600;line-height:1.55;color:#252b26;word-break:break-word;">${escapeHtml(task.title)}</td>
                <td valign="top" align="right" style="padding:1px 0 0 0;font-family:${fontFamily};font-size:12px;font-weight:600;line-height:1.65;color:${task.statusColor};white-space:nowrap;">${escapeHtml(task.statusLabel)}</td>
              </tr>
            </table>
          </td>
        </tr>
        ${followUpsHtml}
      </table>`
    }).join('')

    return `<tr>
      <td style="padding:19px 0 17px 0;${borderBottom}">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin-bottom:11px;">
          <tr>
            <td style="padding:0;font-family:${fontFamily};font-size:17px;font-weight:700;line-height:1.4;color:#252b26;">
              ${escapeHtml(group.label)}<span style="margin-left:10px;font-size:12px;font-weight:500;color:#586458;">${group.tasks.length} 项任务</span>
            </td>
          </tr>
        </table>
        ${tasksHtml}
      </td>
    </tr>`
  }).join('')

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(REPORT_EMAIL_SUBJECT)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f3f4f2;color:#252b26;font-family:${fontFamily};-webkit-text-size-adjust:100%;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;background-color:#f3f4f2;">
    <tr>
      <td align="center" style="padding:20px 12px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:650px;width:100%;border-collapse:separate;background-color:#fffdf8;border:1px solid #e4e6da;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="background-color:#eaf0e5;padding:23px 30px 22px 30px;border-bottom:1px solid #dce5d7;">
              <p style="margin:0 0 9px 0;font-family:${fontFamily};color:#415e49;font-size:13px;font-weight:700;line-height:1.4;">Task Sprite</p>
              <h1 style="margin:0 0 6px 0;font-family:${fontFamily};color:#252b26;font-size:28px;font-weight:700;line-height:1.25;">${escapeHtml(period.title)}</h1>
              <p style="margin:0;font-family:${fontFamily};color:#4e5f52;font-size:14px;line-height:1.5;font-variant-numeric:tabular-nums;">${escapeHtml(period.periodLabel)}</p>
            </td>
          </tr>
          <tr>
            <td style="padding:0 30px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
                ${sectionsHtml}
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:12px 30px;border-top:1px solid #e4e6da;background-color:#f6f6ee;font-family:${fontFamily};color:#505c51;font-size:12px;line-height:1.6;">
              此邮件由 <a href="${escapeHtml(publicUrl)}" style="color:#415e49;text-decoration:underline;">Task Sprite（${escapeHtml(publicHost)}）</a>自动生成。可在小程序「授权与设备 → 汇报邮箱」修改地址或清空停收。
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`

  const textLines: string[] = [
    `Task Sprite · ${period.title}`,
    `周期：${period.periodLabel}`,
    ''
  ]

  for (const group of groups) {
    textLines.push(`【${group.label}】（${group.tasks.length} 项任务）`)
    for (const task of group.tasks) {
      textLines.push(`${task.index}. ${task.title} [${task.statusLabel}]`)
      for (const item of task.followUps) {
        const indented = item.content.replace(/\r?\n/g, '\n     ')
        textLines.push(`   - ${item.date} ${indented}`)
      }
    }
    textLines.push('')
  }

  textLines.push(footerText)

  return {
    subject: REPORT_EMAIL_SUBJECT,
    html,
    text: textLines.join('\n')
  }
}
