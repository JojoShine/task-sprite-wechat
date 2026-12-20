import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import type { PrismaClient } from '../../../generated/prisma/client.js'
import { PRISMA } from '../../../common/database/prisma.provider.js'
import { appLogger } from '../../../common/logging/logger.js'
import { TaskReportEmailService, type RunDueReportsSummary } from './task-report-email.service.js'
import {
  DEFAULT_REPORT_CATCHUP_HOURS,
  DEFAULT_REPORT_SEND_HOUR_CST,
  type ReportPeriodOptions
} from './task-report-period.js'

const DEFAULT_SCAN_INTERVAL_MS = 10 * 60 * 1000
const MIN_SCAN_INTERVAL_MS = 10_000

function parseEnvInt(value: string | undefined, fallback: number, min: number, max: number): number {
  if (!value || !/^\d+$/.test(value.trim())) return fallback
  const parsed = Number(value.trim())
  return parsed >= min && parsed <= max ? parsed : fallback
}

export function loadReportSchedulerConfig(env: NodeJS.ProcessEnv = process.env): {
  enabled: boolean
  scanIntervalMs: number
  periodOptions: ReportPeriodOptions
} {
  const explicit = env.TASK_SPRITE_REPORT_SCHEDULER_ENABLED?.trim().toLowerCase()
  const inTest = Boolean(env.VITEST) || env.NODE_ENV === 'test'
  const enabled = explicit === 'true' ? true : explicit === 'false' ? false : !inTest
  return {
    enabled,
    scanIntervalMs: parseEnvInt(env.TASK_SPRITE_REPORT_SCAN_INTERVAL_MS, DEFAULT_SCAN_INTERVAL_MS, MIN_SCAN_INTERVAL_MS, 24 * 60 * 60 * 1000),
    periodOptions: {
      sendHourCst: parseEnvInt(env.TASK_SPRITE_REPORT_SEND_HOUR_CST, DEFAULT_REPORT_SEND_HOUR_CST, 0, 23),
      catchUpHours: parseEnvInt(env.TASK_SPRITE_REPORT_CATCHUP_HOURS, DEFAULT_REPORT_CATCHUP_HOURS, 1, 168)
    }
  }
}

@Injectable()
export class TaskReportSchedulerService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>
  private running = false

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly reports: TaskReportEmailService
  ) {}

  onModuleInit(): void {
    const config = loadReportSchedulerConfig(process.env)
    if (!config.enabled) return
    this.tick()
    this.timer = setInterval(() => this.tick(), config.scanIntervalMs)
    this.timer.unref()
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  private tick(): void {
    if (this.running) return
    this.running = true
    void this.runOnce(new Date())
      .catch(() => {
        appLogger.error({ category: 'task_sprite_report_email', code: 'SCHEDULER_SCAN_FAILED' })
      })
      .finally(() => {
        this.running = false
      })
  }

  async runOnce(now = new Date()): Promise<RunDueReportsSummary | null> {
    const config = loadReportSchedulerConfig(process.env)
    return this.prisma.$transaction(async tx => {
      const [{ locked }] = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(8292, 2026) AS locked`
      if (!locked) return null
      return this.reports.runDueReports(now, config.periodOptions)
    }, { timeout: 180_000 })
  }
}
