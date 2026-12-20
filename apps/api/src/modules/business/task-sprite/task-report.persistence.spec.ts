import 'reflect-metadata'
import { randomBytes, randomUUID } from 'node:crypto'
import { Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { PrismaPg } from '@prisma/adapter-pg'
import { SignJWT } from 'jose'
import type { SpriteTask } from '@template/contracts'
import { PrismaClient } from '../../../generated/prisma/client.js'
import { PRISMA } from '../../../common/database/prisma.provider.js'
import { AccessGuard } from '../../auth/access.guard.js'
import { hashToken } from '../../auth/session.service.js'
import { FilesService } from '../../files/files.service.js'
import { TaskBreakdownService } from './task-breakdown.service.js'
import { TaskChangesService } from './task-changes.service.js'
import { TaskDeviceService } from './task-device.service.js'
import { TaskPetService } from './task-pet.service.js'
import { TaskReportEmailService } from './task-report-email.service.js'
import {
  MockReportMailTransport,
  TASK_SPRITE_MAIL_TRANSPORT,
  type ReportMailMessage,
  type ReportMailResult,
  type ReportMailTransport
} from './task-report-mailer.js'
import { cstDate, resolvePreviousPeriod } from './task-report-period.js'
import { TaskReportSchedulerService } from './task-report-scheduler.service.js'
import { TaskSpriteController } from './task-sprite.controller.js'
import { TaskDeviceRevokeGuard, TaskSyncGuard } from './task-sync.guard.js'
import { TaskSyncService } from './task-sync.service.js'

const makeTask = (id: string, extra: Partial<SpriteTask> = {}): SpriteTask => ({
  id,
  title: `Task ${id}`,
  description: '',
  priority: 'med',
  status: 'todo',
  dueDate: null,
  dueTime: null,
  createdAt: '2026-11-24T02:00:00.000Z',
  updatedAt: '2026-11-24T02:00:00.000Z',
  startedAt: null,
  completedAt: null,
  inProgress: false,
  ...extra
})

describe.skipIf(!process.env.TEST_DATABASE_URL)('Task Sprite report email persistence & HTTP API', () => {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.TEST_DATABASE_URL! }) })
  const syncService = new TaskSyncService(prisma)
  const createdAccounts: string[] = []
  const createdUsers: string[] = []

  async function createAccount(reportEmail?: string | null): Promise<string> {
    const account = await prisma.taskSpriteAccount.create({
      data: {
        userId: randomUUID(),
        ...(reportEmail !== undefined ? { reportEmail, reportEmailUpdatedAt: new Date() } : {})
      }
    })
    createdAccounts.push(account.userId)
    return account.userId
  }

  async function seedTasks(accountId: string, tasks: SpriteTask[]) {
    await syncService.sync(accountId, {
      cursor: 0,
      mutations: tasks.map(task => ({
        mutationId: randomUUID(),
        taskId: task.id,
        baseRevision: 0,
        deleted: false,
        task
      }))
    })
  }

  afterEach(async () => {
    const accounts = createdAccounts.splice(0)
    const users = createdUsers.splice(0)
    if (accounts.length) {
      await prisma.taskSpriteAccount.deleteMany({ where: { userId: { in: accounts } } })
    }
    if (users.length) {
      await prisma.user.deleteMany({ where: { id: { in: users } } })
    }
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('reads, saves, updates, validates, and clears report email via HTTP and stops delivery after clearing', async () => {
    const secret = 'task-sprite-report-http-secret-32-chars'
    const previousSecret = process.env.JWT_SECRET
    process.env.JWT_SECRET = secret

    const user = await prisma.user.create({ data: { wechatOpenId: 'report-http-' + randomUUID() } })
    createdUsers.push(user.id)
    const otherUser = await prisma.user.create({ data: { wechatOpenId: 'report-http-other-' + randomUUID() } })
    createdUsers.push(otherUser.id)

    const accountId = await createAccount()
    const code = 'TS-' + Array.from(randomBytes(24), n => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[n % 32]).join('').match(/.{4}/g)!.join('-')
    const license = await prisma.taskSpriteLicense.create({
      data: {
        accountId,
        codeHash: hashToken(code.replace(/-/g, '')),
        codeHint: code.slice(-4),
        expiresAt: new Date(Date.now() + 86_400_000)
      }
    })
    await prisma.taskSpriteMembership.create({ data: { userId: user.id, licenseId: license.id } })

    const mockTransport = new MockReportMailTransport()

    @Module({
      controllers: [TaskSpriteController],
      providers: [
        TaskPetService,
        { provide: FilesService, useValue: { readUrl: async () => ({ url: 'https://example.test/pet.png' }) } },
        TaskChangesService,
        TaskBreakdownService,
        TaskReportEmailService,
        { provide: TASK_SPRITE_MAIL_TRANSPORT, useValue: mockTransport },
        AccessGuard,
        TaskSyncGuard,
        TaskDeviceRevokeGuard,
        TaskSyncService,
        TaskDeviceService,
        { provide: PRISMA, useValue: prisma }
      ]
    })
    class TestModule {}

    const app = await NestFactory.create(TestModule, { logger: false })
    await app.listen(0)
    const baseUrl = `${await app.getUrl()}/task-sprite`
    const token = await new SignJWT({ token_use: 'miniapp' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode(secret))
    const otherToken = await new SignJWT({ token_use: 'miniapp' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(otherUser.id)
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode(secret))

    const req = (method: string, auth?: string, body?: unknown, accountHeader?: string) =>
      fetch(`${baseUrl}/report-email`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
          ...(accountHeader ? { 'X-Task-Sprite-Account': accountHeader } : {})
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      })

    try {
      // Unauthenticated -> 401; unlicensed user -> 403; mismatched account header -> 403
      expect((await req('GET')).status).toBe(401)
      expect((await req('GET', otherToken)).status).toBe(403)
      expect((await req('GET', token, undefined, randomUUID())).status).toBe(403)

      // Initial read -> null
      const initial = await req('GET', token, undefined, accountId)
      expect(initial.status).toBe(200)
      expect(await initial.json()).toEqual({ reportEmail: null, updatedAt: null })

      // Invalid format -> 400
      expect((await req('PATCH', token, { reportEmail: 'invalid-email' }, accountId)).status).toBe(400)
      expect((await req('PATCH', token, { reportEmail: 'a@b.c' }, accountId)).status).toBe(400)

      // Save email (with uppercase + surrounding whitespace)
      const saved = await req('PATCH', token, { reportEmail: '  Owner@Example.COM  ' }, accountId)
      expect(saved.status).toBe(200)
      expect(await saved.json()).toMatchObject({ reportEmail: 'owner@example.com', updatedAt: expect.any(String) })

      // Read back reflects saved email
      expect(await (await req('GET', token, undefined, accountId)).json()).toMatchObject({ reportEmail: 'owner@example.com' })

      // Update email takes effect immediately
      const updated = await req('PATCH', token, { reportEmail: 'new.owner@example.com' }, accountId)
      expect(updated.status).toBe(200)
      expect(await updated.json()).toMatchObject({ reportEmail: 'new.owner@example.com' })

      // Seed task inside previous week and clear email with whitespace string -> normalized to null
      await seedTasks(accountId, [makeTask(randomUUID(), { title: '本周任务', createdAt: '2026-11-25T03:00:00.000Z' })])
      const cleared = await req('PATCH', token, { reportEmail: '   ' }, accountId)
      expect(cleared.status).toBe(200)
      expect(await cleared.json()).toMatchObject({ reportEmail: null })

      // Run due reports after clearing -> must NOT send any email
      const reportService = app.get(TaskReportEmailService)
      const runResult = await reportService.runDueReports(cstDate(2026, 11, 30, 8, 0, 0))
      expect(runResult.sent).toBe(0)
      expect(mockTransport.sent).toHaveLength(0)
    } finally {
      await app.close()
      if (previousSecret === undefined) delete process.env.JWT_SECRET
      else process.env.JWT_SECRET = previousSecret
    }
  })

  it('delivers end-to-end via mock transport, skips empty/idle periods, and deduplicates sent & retries failed deliveries', async () => {
    const activeAccount = await createAccount('active@example.com')
    const emptyAccount = await createAccount('empty@example.com')
    const noEmailAccount = await createAccount(null)

    await seedTasks(activeAccount, [
      makeTask('task-a', {
        title: '完成自动周报接口',
        projectTag: '桌宠',
        status: 'completed',
        createdAt: '2026-11-23T02:00:00.000Z',
        completedAt: '2026-11-26T04:00:00.000Z',
        followUps: [
          { id: 'f-out', content: '上周旧记录', createdAt: '2026-11-20T02:00:00.000Z' },
          { id: 'f-in', content: '已完成接口联调', createdAt: '2026-11-25T08:00:00.000Z' }
        ]
      }),
      makeTask('task-b', {
        title: '整理文档',
        projectTag: null,
        status: 'todo',
        inProgress: true,
        executionState: 'working',
        createdAt: '2026-11-27T03:00:00.000Z'
      })
    ])

    // emptyAccount only has a historical idle task -> must be skipped
    await seedTasks(emptyAccount, [
      makeTask('idle-only', {
        title: '历史静置任务',
        createdAt: '2026-06-01T02:00:00.000Z',
        updatedAt: '2026-11-25T02:00:00.000Z'
      })
    ])

    // noEmailAccount has active task but no email -> must be skipped
    await seedTasks(noEmailAccount, [
      makeTask('no-email-task', {
        title: '无邮箱任务',
        createdAt: '2026-11-25T02:00:00.000Z'
      })
    ])

    // First attempt fails on transport -> records failed delivery; second attempt succeeds -> sent; third attempt skipped!
    let shouldFail = true
    const mockInner = new MockReportMailTransport()
    const flakyTransport: ReportMailTransport = {
      kind: 'mock',
      async send(message: ReportMailMessage): Promise<ReportMailResult> {
        if (shouldFail) throw new Error('Simulated SMTP temporary outage')
        return mockInner.send(message)
      }
    }

    const service = new TaskReportEmailService(prisma, flakyTransport)
    const scheduler = new TaskReportSchedulerService(prisma, service)
    const mondayMorning = cstDate(2026, 11, 30, 8, 0, 0)

    // Attempt 1: transport fails -> delivery recorded as 'failed' with error, emptyAccount skipped
    const first = await scheduler.runOnce(mondayMorning)
    expect(first).not.toBeNull()
    expect(first!.duePeriods).toEqual([{ periodType: 'weekly', periodKey: '2026-11-23_2026-11-29' }])
    expect(first!.sent).toBe(0)
    expect(first!.failed).toBe(1)
    expect(first!.skippedEmpty).toBeGreaterThanOrEqual(1)
    expect(mockInner.sent).toHaveLength(0)

    const failedRow = await prisma.taskSpriteReportDelivery.findUnique({
      where: {
        accountId_periodType_periodKey: {
          accountId: activeAccount,
          periodType: 'weekly',
          periodKey: '2026-11-23_2026-11-29'
        }
      }
    })
    expect(failedRow).toMatchObject({
      status: 'failed',
      attempts: 1,
      lastError: 'Simulated SMTP temporary outage'
    })

    // Attempt 2: transport recovers -> reuses same row, updates status to 'sent', attempts = 2
    shouldFail = false
    const retry = await scheduler.runOnce(cstDate(2026, 11, 30, 8, 10, 0))
    expect(retry!.sent).toBe(1)
    expect(retry!.failed).toBe(0)
    expect(mockInner.sent).toHaveLength(1)
    expect(mockInner.sent[0].to).toBe('active@example.com')
    expect(mockInner.sent[0].subject).toBe('Task Sprite')
    expect(mockInner.sent[0].html).toContain('任务周报')
    expect(mockInner.sent[0].html).toContain('2026 年 11 月 23 日 – 11 月 29 日')
    expect(mockInner.sent[0].html).toContain('href="https://tbtparent.me"')
    expect(mockInner.sent[0].html).toContain('完成自动周报接口')
    expect(mockInner.sent[0].html).toContain('已完成接口联调')
    expect(mockInner.sent[0].html).not.toContain('上周旧记录')
    expect(mockInner.sent[0].html).toContain('未归项目')
    expect(mockInner.sent[0].text).toContain('1. 完成自动周报接口 [已完成]')

    const sentRow = await prisma.taskSpriteReportDelivery.findUnique({
      where: { id: failedRow!.id }
    })
    expect(sentRow).toMatchObject({
      id: failedRow!.id,
      status: 'sent',
      attempts: 2,
      lastError: null
    })
    expect(sentRow!.sentAt).not.toBeNull()
    expect(sentRow!.providerMessageId).toBeTruthy()

    // Attempt 3: re-run inside catch-up window -> strictly skipped (no duplicate email!)
    const rerun = await scheduler.runOnce(cstDate(2026, 11, 30, 9, 0, 0))
    expect(rerun!.sent).toBe(0)
    expect(rerun!.skippedSent).toBeGreaterThanOrEqual(1)
    expect(mockInner.sent).toHaveLength(1)

    // Verify no delivery row was created for emptyAccount or noEmailAccount
    const otherDeliveries = await prisma.taskSpriteReportDelivery.findMany({
      where: { accountId: { in: [emptyAccount, noEmailAccount] } }
    })
    expect(otherDeliveries).toHaveLength(0)

    // Verify overlap day (2024-01-01 Monday 08:00 CST) sends weekly, monthly, and yearly independently (1 each)
    const overlapAccount = await createAccount('overlap@example.com')
    await seedTasks(overlapAccount, [
      makeTask('overlap-task', {
        title: '年末收官任务',
        projectTag: '年度项目',
        status: 'completed',
        createdAt: '2023-12-27T02:00:00.000Z',
        completedAt: '2023-12-29T08:00:00.000Z'
      })
    ])
    const overlapRun = await service.runDueReports(cstDate(2024, 1, 1, 8, 0, 0))
    const overlapSent = overlapRun.outcomes.filter(item => item.accountId === overlapAccount && item.status === 'sent')
    expect(overlapSent.map(item => `${item.periodType}:${item.periodKey}`)).toEqual([
      'weekly:2023-12-25_2023-12-31',
      'monthly:2023-12',
      'yearly:2023'
    ])
    const overlapMails = mockInner.sent.filter(item => item.to === 'overlap@example.com')
    expect(overlapMails.map(item => item.subject)).toEqual(['Task Sprite', 'Task Sprite', 'Task Sprite'])
    expect(overlapMails[0].html).toContain('任务周报')
    expect(overlapMails[1].html).toContain('任务月报')
    expect(overlapMails[2].html).toContain('任务年报')
    // Re-running overlap day sends 0 additional emails for overlapAccount
    const overlapRerun = await service.runDueReports(cstDate(2024, 1, 1, 9, 0, 0))
    expect(overlapRerun.outcomes.filter(item => item.accountId === overlapAccount && item.status === 'sent')).toEqual([])

    // Verify single-period dispatch directly on leap-year February
    const leapPeriod = resolvePreviousPeriod('monthly', cstDate(2024, 3, 1, 8, 0, 0))
    expect(leapPeriod.periodKey).toBe('2024-02')
  })
})
