import { BadRequestException, Inject, Injectable } from '@nestjs/common'
import type { SpriteReportEmailSettings, SpriteReportPeriodType, SpriteTask } from '@template/contracts'
import { Prisma, type PrismaClient } from '../../../generated/prisma/client.js'
import { PRISMA } from '../../../common/database/prisma.provider.js'
import { appLogger } from '../../../common/logging/logger.js'
import { buildPeriodReport, renderReportEmail } from './task-report-builder.js'
import { TASK_SPRITE_MAIL_TRANSPORT, type ReportMailTransport } from './task-report-mailer.js'
import {
  resolveDuePeriods,
  resolvePreviousPeriod,
  type ReportPeriodOptions,
  type ResolvedReportPeriod
} from './task-report-period.js'

const STALE_SENDING_MS = 15 * 60 * 1000
const EMAIL_LOCAL_PATTERN = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/
const EMAIL_DOMAIN_PATTERN = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/
const EMAIL_TLD_PATTERN = /\.[a-zA-Z]{2,}$/

export function isValidReportEmail(value: string): boolean {
  if (!value || value.length > 254 || /[\s\r\n\x00-\x1F\x7F]/.test(value)) return false
  const parts = value.split('@')
  if (parts.length !== 2) return false
  const [local, domain] = parts
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false
  if (!EMAIL_LOCAL_PATTERN.test(local)) return false
  if (!domain || domain.length > 253 || !EMAIL_DOMAIN_PATTERN.test(domain) || !EMAIL_TLD_PATTERN.test(domain)) return false
  return true
}

export function validateReportEmailInput(value: unknown): { reportEmail: string | null } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('Invalid report email request')
  }
  const input = value as Record<string, unknown>
  const keys = Object.keys(input)
  if (keys.length !== 1 || keys[0] !== 'reportEmail') {
    throw new BadRequestException('Invalid report email request')
  }
  const raw = input.reportEmail
  if (raw === null) return { reportEmail: null }
  if (typeof raw !== 'string') {
    throw new BadRequestException('Invalid report email address')
  }
  const trimmed = raw.trim()
  if (!trimmed) return { reportEmail: null }
  if (!isValidReportEmail(trimmed)) {
    throw new BadRequestException('Invalid report email address')
  }
  return { reportEmail: trimmed.toLowerCase() }
}

export type DispatchStatus =
  | 'sent'
  | 'failed'
  | 'skipped_no_email'
  | 'skipped_empty'
  | 'skipped_sent'
  | 'skipped_inflight'

export interface DispatchOutcome {
  accountId: string
  periodType: SpriteReportPeriodType
  periodKey: string
  status: DispatchStatus
  deliveryId?: string
  messageId?: string
  taskCount?: number
  error?: string
}

export interface RunDueReportsSummary {
  duePeriods: Array<{ periodType: SpriteReportPeriodType; periodKey: string }>
  processedAccounts: number
  sent: number
  failed: number
  skippedNoEmail: number
  skippedEmpty: number
  skippedSent: number
  skippedInflight: number
  outcomes: DispatchOutcome[]
}

@Injectable()
export class TaskReportEmailService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(TASK_SPRITE_MAIL_TRANSPORT) private readonly mailer: ReportMailTransport
  ) {}

  async getSettings(accountId: string): Promise<SpriteReportEmailSettings> {
    const account = await this.prisma.taskSpriteAccount.findUnique({
      where: { userId: accountId },
      select: { reportEmail: true, reportEmailUpdatedAt: true }
    })
    return {
      reportEmail: account?.reportEmail ?? null,
      updatedAt: account?.reportEmailUpdatedAt?.toISOString() ?? null
    }
  }

  async updateSettings(accountId: string, parsed: { reportEmail: string | null }): Promise<SpriteReportEmailSettings> {
    const now = new Date()
    const account = await this.prisma.taskSpriteAccount.upsert({
      where: { userId: accountId },
      create: {
        userId: accountId,
        reportEmail: parsed.reportEmail,
        reportEmailUpdatedAt: now
      },
      update: {
        reportEmail: parsed.reportEmail,
        reportEmailUpdatedAt: now
      },
      select: { reportEmail: true, reportEmailUpdatedAt: true }
    })
    return {
      reportEmail: account.reportEmail ?? null,
      updatedAt: account.reportEmailUpdatedAt?.toISOString() ?? null
    }
  }

  async dispatchAccountPeriod(
    accountId: string,
    period: ResolvedReportPeriod,
    now = new Date()
  ): Promise<DispatchOutcome> {
    const base = { accountId, periodType: period.periodType, periodKey: period.periodKey }
    const account = await this.prisma.taskSpriteAccount.findUnique({
      where: { userId: accountId },
      select: { reportEmail: true }
    })
    const recipientEmail = account?.reportEmail?.trim() || null
    if (!recipientEmail) {
      return { ...base, status: 'skipped_no_email' }
    }

    const rows = await this.prisma.taskSpriteTask.findMany({
      where: { userId: accountId, deleted: false },
      select: { payload: true }
    })
    const tasks = rows
      .map(row => row.payload as unknown as SpriteTask | null)
      .filter((task): task is SpriteTask => Boolean(task && typeof task.id === 'string' && typeof task.title === 'string'))

    const report = buildPeriodReport(tasks, period)
    if (!report) {
      return { ...base, status: 'skipped_empty' }
    }

    const existing = await this.prisma.taskSpriteReportDelivery.findUnique({
      where: {
        accountId_periodType_periodKey: {
          accountId,
          periodType: period.periodType,
          periodKey: period.periodKey
        }
      }
    })

    if (existing?.status === 'sent') {
      return { ...base, status: 'skipped_sent', deliveryId: existing.id }
    }
    if (existing?.status === 'sending' && now.getTime() - existing.updatedAt.getTime() < STALE_SENDING_MS) {
      return { ...base, status: 'skipped_inflight', deliveryId: existing.id }
    }

    let deliveryId: string
    if (!existing) {
      try {
        const created = await this.prisma.taskSpriteReportDelivery.create({
          data: {
            accountId,
            periodType: period.periodType,
            periodKey: period.periodKey,
            periodStart: period.start,
            periodEnd: period.endInclusive,
            recipientEmail,
            status: 'sending',
            attempts: 1,
            taskCount: report.taskCount,
            lastError: null
          },
          select: { id: true }
        })
        deliveryId = created.id
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          return { ...base, status: 'skipped_inflight' }
        }
        throw error
      }
    } else {
      const claimed = await this.prisma.taskSpriteReportDelivery.updateMany({
        where: {
          id: existing.id,
          status: existing.status,
          updatedAt: existing.updatedAt
        },
        data: {
          status: 'sending',
          attempts: { increment: 1 },
          recipientEmail,
          taskCount: report.taskCount,
          periodStart: period.start,
          periodEnd: period.endInclusive,
          lastError: null
        }
      })
      if (claimed.count !== 1) {
        return { ...base, status: 'skipped_inflight', deliveryId: existing.id }
      }
      deliveryId = existing.id
    }

    const rendered = renderReportEmail(report)
    try {
      const result = await this.mailer.send({
        to: recipientEmail,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        metadata: {
          accountId,
          periodType: period.periodType,
          periodKey: period.periodKey
        }
      })
      await this.prisma.taskSpriteReportDelivery.update({
        where: { id: deliveryId },
        data: {
          status: 'sent',
          sentAt: now,
          providerMessageId: result.messageId,
          lastError: null
        }
      })
      return {
        ...base,
        status: 'sent',
        deliveryId,
        messageId: result.messageId,
        taskCount: report.taskCount
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await this.prisma.taskSpriteReportDelivery.update({
        where: { id: deliveryId },
        data: {
          status: 'failed',
          lastError: message.slice(0, 1000)
        }
      })
      appLogger.warn({
        category: 'task_sprite_report_email',
        code: 'DELIVERY_FAILED',
        accountId,
        periodType: period.periodType,
        periodKey: period.periodKey
      })
      return {
        ...base,
        status: 'failed',
        deliveryId,
        taskCount: report.taskCount,
        error: message
      }
    }
  }

  async runPeriods(periods: ReadonlyArray<ResolvedReportPeriod>, now = new Date()): Promise<RunDueReportsSummary> {
    const summary: RunDueReportsSummary = {
      duePeriods: periods.map(period => ({ periodType: period.periodType, periodKey: period.periodKey })),
      processedAccounts: 0,
      sent: 0,
      failed: 0,
      skippedNoEmail: 0,
      skippedEmpty: 0,
      skippedSent: 0,
      skippedInflight: 0,
      outcomes: []
    }
    if (periods.length === 0) return summary

    const accounts = await this.prisma.taskSpriteAccount.findMany({
      where: { reportEmail: { not: null } },
      select: { userId: true }
    })
    summary.processedAccounts = accounts.length

    for (const period of periods) {
      for (const account of accounts) {
        const outcome = await this.dispatchAccountPeriod(account.userId, period, now)
        summary.outcomes.push(outcome)
        if (outcome.status === 'sent') summary.sent++
        else if (outcome.status === 'failed') summary.failed++
        else if (outcome.status === 'skipped_no_email') summary.skippedNoEmail++
        else if (outcome.status === 'skipped_empty') summary.skippedEmpty++
        else if (outcome.status === 'skipped_sent') summary.skippedSent++
        else if (outcome.status === 'skipped_inflight') summary.skippedInflight++
      }
    }

    return summary
  }

  async runDueReports(now = new Date(), options?: ReportPeriodOptions): Promise<RunDueReportsSummary> {
    const periods = resolveDuePeriods(now, options)
    return this.runPeriods(periods, now)
  }

  async runPeriod(
    periodType: SpriteReportPeriodType,
    now = new Date(),
    options?: ReportPeriodOptions
  ): Promise<RunDueReportsSummary> {
    const period = resolvePreviousPeriod(periodType, now, options)
    return this.runPeriods([period], now)
  }
}
