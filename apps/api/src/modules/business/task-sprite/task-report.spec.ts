import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SpriteTask } from '@template/contracts'
import {
  buildPeriodReport,
  DEFAULT_TASK_SPRITE_PUBLIC_URL,
  escapeHtml,
  renderReportEmail,
  resolveTaskSpritePublicUrl,
  UNTAGGED_PROJECT_LABEL
} from './task-report-builder.js'
import { validateReportEmailInput } from './task-report-email.service.js'
import {
  createReportMailTransportFromEnv,
  describeReportMailConfig,
  extractEmailAddress,
  HttpReportMailTransport,
  MockReportMailTransport,
  SmtpReportMailTransport
} from './task-report-mailer.js'
import {
  cstDate,
  resolveDuePeriods,
  resolvePreviousPeriod
} from './task-report-period.js'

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

describe('Task Sprite report periods (Asia/Shanghai UTC+8)', () => {
  it('computes natural week Monday 00:00 CST to Sunday 23:59:59.999 CST', () => {
    // Monday 2026-11-30 08:00:00 CST
    const now = cstDate(2026, 11, 30, 8, 0, 0)
    const weekly = resolvePreviousPeriod('weekly', now)
    expect(weekly.periodKey).toBe('2026-11-23_2026-11-29')
    expect(weekly.start.toISOString()).toBe('2026-11-22T16:00:00.000Z')
    expect(weekly.endInclusive.toISOString()).toBe('2026-11-29T15:59:59.999Z')
    expect(weekly.endExclusive.toISOString()).toBe('2026-11-29T16:00:00.000Z')
    expect(weekly.sendAfter.toISOString()).toBe('2026-11-30T00:00:00.000Z')
    expect(weekly.subject).toBe('Task Sprite')
    expect(weekly.periodLabel).toBe('2026 年 11 月 23 日 – 11 月 29 日')
  })

  it('handles 30-day, 31-day, non-leap Feb (28 days), and leap Feb (29 days) natural months', () => {
    const febLeap = resolvePreviousPeriod('monthly', cstDate(2024, 3, 1, 8, 0, 0))
    expect(febLeap.periodKey).toBe('2024-02')
    expect(febLeap.startDay).toBe('2024-02-01')
    expect(febLeap.endDay).toBe('2024-02-29')
    expect(febLeap.start.toISOString()).toBe('2024-01-31T16:00:00.000Z')
    expect(febLeap.endInclusive.toISOString()).toBe('2024-02-29T15:59:59.999Z')

    const febNonLeap = resolvePreviousPeriod('monthly', cstDate(2025, 3, 1, 8, 0, 0))
    expect(febNonLeap.periodKey).toBe('2025-02')
    expect(febNonLeap.startDay).toBe('2025-02-01')
    expect(febNonLeap.endDay).toBe('2025-02-28')

    const april = resolvePreviousPeriod('monthly', cstDate(2026, 5, 1, 8, 0, 0))
    expect(april.periodKey).toBe('2026-04')
    expect(april.endDay).toBe('2026-04-30')

    const decPrevYear = resolvePreviousPeriod('monthly', cstDate(2026, 1, 1, 8, 0, 0))
    expect(decPrevYear.periodKey).toBe('2025-12')
    expect(decPrevYear.startDay).toBe('2025-12-01')
    expect(decPrevYear.endDay).toBe('2025-12-31')
    expect(decPrevYear.subject).toBe('Task Sprite')
  })

  it('handles cross-year UTC vs Beijing time boundaries accurately for yearly reports', () => {
    // 2026-01-01 08:00:00 CST = 2026-01-01T00:00:00.000Z
    const yearly = resolvePreviousPeriod('yearly', cstDate(2026, 1, 1, 8, 0, 0))
    expect(yearly.periodKey).toBe('2025')
    // 2025-01-01 00:00:00.000 CST = 2024-12-31T16:00:00.000Z
    expect(yearly.start.toISOString()).toBe('2024-12-31T16:00:00.000Z')
    // 2025-12-31 23:59:59.999 CST = 2025-12-31T15:59:59.999Z
    expect(yearly.endInclusive.toISOString()).toBe('2025-12-31T15:59:59.999Z')
    expect(yearly.subject).toBe('Task Sprite')
    expect(yearly.periodLabel).toBe('2025 年 1 月 1 日 – 12 月 31 日')

    const tasks = [
      // 2024-12-31 23:59:59.999 CST (UTC 15:59:59.999Z) -> belongs to 2024, MUST be excluded
      makeTask('too-early', { createdAt: '2024-12-31T15:59:59.999Z' }),
      // 2025-01-01 00:00:00.000 CST (UTC 2024-12-31T16:00:00.000Z) -> belongs to 2025, INCLUDED
      makeTask('start-edge', { createdAt: '2024-12-31T16:00:00.000Z' }),
      // 2025-12-31 23:59:59.999 CST (UTC 2025-12-31T15:59:59.999Z) -> belongs to 2025, INCLUDED
      makeTask('end-edge', { createdAt: '2025-12-31T15:59:59.999Z' }),
      // 2026-01-01 00:00:00.000 CST (UTC 2025-12-31T16:00:00.000Z) -> belongs to 2026, MUST be excluded
      makeTask('next-year', { createdAt: '2025-12-31T16:00:00.000Z' })
    ]

    const report = buildPeriodReport(tasks, yearly)
    expect(report).not.toBeNull()
    expect(report!.groups[0].tasks.map(task => task.id)).toEqual(['start-edge', 'end-edge'])
  })

  it('triggers weekly, monthly, and yearly independently on overlap day (Monday Jan 1) and respects 08:00 CST cutoff', () => {
    // 2024-01-01 is a Monday!
    expect(resolveDuePeriods(cstDate(2024, 1, 1, 7, 59, 59))).toEqual([])

    const due = resolveDuePeriods(cstDate(2024, 1, 1, 8, 0, 0))
    expect(due.map(item => `${item.periodType}:${item.periodKey}`)).toEqual([
      'weekly:2023-12-25_2023-12-31',
      'monthly:2023-12',
      'yearly:2023'
    ])

    // Mid-month Thursday (2026-11-19 10:00 CST) -> no period due
    expect(resolveDuePeriods(cstDate(2026, 11, 19, 10, 0, 0))).toEqual([])
  })
})

describe('Task Sprite report builder & email renderer', () => {
  it('excludes historical idle tasks and skips completely empty periods', () => {
    const period = resolvePreviousPeriod('weekly', cstDate(2026, 11, 30, 8, 0, 0))
    const idleHistorical = makeTask('idle-old', {
      title: '半年前遗留任务',
      createdAt: '2026-05-01T01:00:00.000Z',
      updatedAt: '2026-11-25T05:00:00.000Z', // updatedAt alone without completion or followUp must NOT trigger
      followUps: [{ id: 'old-step', content: '旧进展', createdAt: '2026-11-22T15:59:59.999Z' }] // 2026-11-22 23:59:59.999 CST
    })

    expect(buildPeriodReport([idleHistorical], period)).toBeNull()
  })

  it('groups by project with untagged last, numbers from 1 per group, preserves statuses, filters in-period followUps, uses inline styles, and escapes HTML', () => {
    const period = resolvePreviousPeriod('weekly', cstDate(2026, 11, 30, 8, 0, 0))
    const tasks: SpriteTask[] = [
      // Created before period, completed inside period -> INCLUDED
      makeTask('t-done', {
        title: '项目标签同步 <script>alert(1)</script>',
        projectTag: '桌宠',
        status: 'completed',
        createdAt: '2026-11-01T02:00:00.000Z',
        completedAt: '2026-11-26T04:00:00.000Z',
        followUps: [
          { id: 'fu-old', content: '周期外旧进展不应出现', createdAt: '2026-11-20T02:00:00.000Z' },
          { id: 'fu-2', content: '测试断网重连 & <b>转义</b>', createdAt: '2026-11-26T03:00:00.000Z' },
          { id: 'fu-1', content: '验证桌宠新增标签后小程序可选', createdAt: '2026-11-24T01:00:00.000Z' }
        ]
      }),
      // Created before period, NOT completed, but has followUp inside period -> INCLUDED
      makeTask('t-working', {
        title: '汇报邮件模板',
        projectTag: '桌宠',
        status: 'todo',
        inProgress: true,
        executionState: 'working',
        createdAt: '2026-10-10T02:00:00.000Z',
        followUps: [
          { id: 'fu-w1', content: '整理项目分组和任务展示规则', createdAt: '2026-11-28T16:30:00.000Z' } // 2026-11-29 00:30 CST
        ]
      }),
      // Created inside period, waiting status, another project
      makeTask('t-waiting', {
        title: '更新下载页说明',
        projectTag: '官网改版',
        status: 'todo',
        inProgress: true,
        executionState: 'waiting',
        createdAt: '2026-11-25T02:00:00.000Z',
        followUps: [
          { id: 'fu-wait', content: '已提交新版文案，等待确认', createdAt: '2026-11-25T08:00:00.000Z' }
        ]
      }),
      // Untagged task created inside period -> MUST appear in last group 未归项目
      makeTask('t-untagged', {
        title: '整理本地任务备份',
        projectTag: null,
        status: 'todo',
        createdAt: '2026-11-27T02:00:00.000Z'
      }),
      // Historical idle task -> EXCLUDED
      makeTask('t-idle', {
        title: '历史静置任务',
        projectTag: '官网改版',
        createdAt: '2026-08-01T00:00:00.000Z'
      })
    ]

    const report = buildPeriodReport(tasks, period)
    expect(report).not.toBeNull()
    expect(report!.taskCount).toBe(4)
    // Untagged group is strictly last
    expect(report!.groups.map(group => group.label)).toEqual(['官网改版', '桌宠', UNTAGGED_PROJECT_LABEL])

    // Numbering resets to 1 inside each project group
    const spriteGroup = report!.groups.find(group => group.label === '桌宠')!
    expect(spriteGroup.tasks.map(t => [t.index, t.statusLabel])).toEqual([
      [1, '已完成'],
      [2, '进行中']
    ])
    // In-period followUps only, sorted ascending, with Beijing date
    expect(spriteGroup.tasks[0].followUps).toEqual([
      { id: 'fu-1', date: '2026-11-24', content: '验证桌宠新增标签后小程序可选', createdAt: '2026-11-24T01:00:00.000Z' },
      { id: 'fu-2', date: '2026-11-26', content: '测试断网重连 & <b>转义</b>', createdAt: '2026-11-26T03:00:00.000Z' }
    ])
    // UTC 2026-11-28T16:30:00Z is Beijing 2026-11-29!
    expect(spriteGroup.tasks[1].followUps[0].date).toBe('2026-11-29')

    const websiteGroup = report!.groups.find(group => group.label === '官网改版')!
    expect(websiteGroup.tasks.map(t => [t.index, t.statusLabel])).toEqual([[1, '等待结果']])

    const untaggedGroup = report!.groups.at(-1)!
    expect(untaggedGroup.label).toBe(UNTAGGED_PROJECT_LABEL)
    expect(untaggedGroup.tasks.map(t => [t.index, t.statusLabel])).toEqual([[1, '待办']])

    const rendered = renderReportEmail(report!)
    expect(rendered.subject).toBe('Task Sprite')
    expect(rendered.html).toContain('任务周报')
    expect(rendered.html).toContain('2026 年 11 月 23 日 – 11 月 29 日')
    expect(rendered.text).toContain('Task Sprite · 任务周报')
    expect(rendered.text).toContain('周期：2026 年 11 月 23 日 – 11 月 29 日')
    // Uses inline styles and literal numbers; NO <style> block or CSS counters
    expect(rendered.html).not.toContain('<style')
    expect(rendered.html).not.toContain('counter(')
    expect(rendered.html).toContain('style="')
    expect(rendered.html).toContain('>1.</td>')
    expect(rendered.html).toContain('>2.</td>')
    // Preserves statuses and dated followUps while omitting out-of-period followUps
    expect(rendered.html).toContain('已完成')
    expect(rendered.html).toContain('进行中')
    expect(rendered.html).toContain('等待结果')
    expect(rendered.html).toContain('待办')
    expect(rendered.html).toContain('2026-11-24')
    expect(rendered.html).toContain('2026-11-29')
    expect(rendered.html).not.toContain('周期外旧进展不应出现')
    expect(rendered.html).not.toContain('历史静置任务')
    // Proper HTML escaping prevents XSS
    expect(rendered.html).not.toContain('<script>')
    expect(rendered.html).not.toContain('<b>转义</b>')
    expect(rendered.html).toContain(escapeHtml('<script>alert(1)</script>'))
    expect(rendered.html).toContain('&amp; &lt;b&gt;转义&lt;/b&gt;')
    // Plain text fallback matches structure
    expect(rendered.text).toContain('【官网改版】（1 项任务）')
    expect(rendered.text).toContain('【桌宠】（2 项任务）')
    expect(rendered.text).toContain('【未归项目】（1 项任务）')
    expect(rendered.text).toContain('1. 项目标签同步 <script>alert(1)</script> [已完成]')
    expect(rendered.text).toContain('   - 2026-11-24 验证桌宠新增标签后小程序可选')
    expect(rendered.text).not.toContain('周期外旧进展不应出现')
    // Product domain aligns to tbtparent.me by default and is configurable via TASK_SPRITE_PUBLIC_URL
    expect(resolveTaskSpritePublicUrl({})).toBe(DEFAULT_TASK_SPRITE_PUBLIC_URL)
    expect(rendered.html).toContain('href="https://tbtparent.me"')
    expect(rendered.html).toContain('Task Sprite（tbtparent.me）')
    expect(rendered.text).toContain('https://tbtparent.me')
    const customRendered = renderReportEmail(report!, { publicUrl: 'https://custom.tbtparent.me/' })
    expect(customRendered.html).toContain('href="https://custom.tbtparent.me"')
    expect(customRendered.html).toContain('Task Sprite（custom.tbtparent.me）')
  })

  it('uses fixed subject Task Sprite across weekly, monthly, and yearly reports while keeping period titles, dates, and tbtparent.me links in body', () => {
    const cases = [
      {
        period: resolvePreviousPeriod('weekly', cstDate(2026, 11, 30, 8, 0, 0)),
        taskAt: '2026-11-25T03:00:00.000Z',
        expectedTitle: '任务周报',
        expectedLabel: '2026 年 11 月 23 日 – 11 月 29 日'
      },
      {
        period: resolvePreviousPeriod('monthly', cstDate(2026, 12, 1, 8, 0, 0)),
        taskAt: '2026-11-15T03:00:00.000Z',
        expectedTitle: '任务月报',
        expectedLabel: '2026 年 11 月 1 日 – 11 月 30 日'
      },
      {
        period: resolvePreviousPeriod('yearly', cstDate(2026, 1, 1, 8, 0, 0)),
        taskAt: '2025-07-01T03:00:00.000Z',
        expectedTitle: '任务年报',
        expectedLabel: '2025 年 1 月 1 日 – 12 月 31 日'
      }
    ]

    for (const item of cases) {
      const report = buildPeriodReport([
        makeTask(`t-${item.period.periodType}`, {
          title: '核心交付任务',
          projectTag: '桌宠',
          status: 'completed',
          createdAt: item.taskAt,
          completedAt: item.taskAt,
          followUps: [{ id: `fu-${item.period.periodType}`, content: '完成联调验收', createdAt: item.taskAt }]
        })
      ], item.period)
      expect(report).not.toBeNull()
      const rendered = renderReportEmail(report!)
      expect(rendered.subject).toBe('Task Sprite')
      expect(rendered.html).toContain(item.expectedTitle)
      expect(rendered.html).toContain(item.expectedLabel)
      expect(rendered.html).toContain('href="https://tbtparent.me"')
      expect(rendered.html).toContain('完成联调验收')
      expect(rendered.text).toContain(`Task Sprite · ${item.expectedTitle}`)
      expect(rendered.text).toContain(`周期：${item.expectedLabel}`)
      expect(rendered.text).toContain('https://tbtparent.me')
    }
  })
})

describe('Task Sprite report email validation & transports', () => {
  it('validates, normalizes, trims, and clears report email inputs', () => {
    expect(validateReportEmailInput({ reportEmail: '  Alice.Team+1@Example.COM  ' })).toEqual({
      reportEmail: 'alice.team+1@example.com'
    })
    expect(validateReportEmailInput({ reportEmail: null })).toEqual({ reportEmail: null })
    expect(validateReportEmailInput({ reportEmail: '' })).toEqual({ reportEmail: null })
    expect(validateReportEmailInput({ reportEmail: '   ' })).toEqual({ reportEmail: null })

    for (const invalid of [
      null,
      'alice@example.com',
      {},
      { reportEmail: 'alice@example.com', extra: true },
      { reportEmail: 123 },
      { reportEmail: 'not-an-email' },
      { reportEmail: 'alice@localhost' },
      { reportEmail: 'alice..bob@example.com' },
      { reportEmail: 'alice@example.com\r\nBcc: evil@example.com' }
    ]) {
      expect(() => validateReportEmailInput(invalid)).toThrow()
    }
  })

  it('writes local mock email artifacts when outputDir is configured', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'task-sprite-mock-mail-'))
    try {
      const transport = new MockReportMailTransport({ outputDir: dir })
      const result = await transport.send({
        to: 'user@example.com',
        subject: 'Task Sprite 周报｜2026/11/23–11/29',
        html: '<html><body>hello</body></html>',
        text: 'hello',
        metadata: { accountId: '12345678-1234-1234-1234-1234567890ab', periodType: 'weekly', periodKey: '2026-11-23_2026-11-29' }
      })
      expect(result.transport).toBe('mock')
      expect(result.mockFilePath).toBeTruthy()
      expect(await readFile(result.mockFilePath!, 'utf8')).toContain('hello')
      expect(transport.sent).toHaveLength(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('delivers via HTTP JSON Mail API transport and validates env config', async () => {
    const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      expect(body).toMatchObject({
        from: 'Task Sprite <reports@example.com>',
        to: ['user@example.com'],
        subject: 'Test Subject',
        reply_to: 'support@example.com'
      })
      return Response.json({ id: 'msg_http_123' })
    }) as unknown as typeof fetch

    const transport = new HttpReportMailTransport({
      url: 'https://api.resend.com/emails',
      apiKey: 're_test_key',
      from: 'Task Sprite <reports@example.com>',
      replyTo: 'support@example.com',
      fetcher
    })
    const result = await transport.send({
      to: 'user@example.com',
      subject: 'Test Subject',
      html: '<p>Hi</p>',
      text: 'Hi'
    })
    expect(result).toEqual({ messageId: 'msg_http_123', transport: 'http' })

    expect(() => createReportMailTransportFromEnv({ TASK_SPRITE_MAIL_TRANSPORT: 'http' })).toThrow()
    expect(() => createReportMailTransportFromEnv({ TASK_SPRITE_MAIL_TRANSPORT: 'smtp' })).toThrow()
    expect(createReportMailTransportFromEnv({}).kind).toBe('mock')
  })

  it('delivers UTF-8 multipart/alternative MIME message over SMTP transport', async () => {
    const commands: string[] = []
    let receivedData = ''
    const server = net.createServer(socket => {
      let inData = false
      let buf = ''
      socket.write('220 mock.smtp.local ESMTP ready\r\n')
      socket.on('data', chunk => {
        buf += chunk.toString('utf8')
        if (inData) {
          const endIdx = buf.indexOf('\r\n.\r\n')
          if (endIdx !== -1) {
            receivedData = buf.slice(0, endIdx)
            buf = buf.slice(endIdx + 5)
            inData = false
            socket.write('250 2.0.0 Ok: queued\r\n')
          }
          return
        }
        let nl = buf.indexOf('\r\n')
        while (nl !== -1) {
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 2)
          commands.push(line)
          if (line.startsWith('EHLO')) socket.write('250-mock.smtp.local\r\n250 AUTH PLAIN\r\n')
          else if (line.startsWith('AUTH PLAIN')) socket.write('235 2.7.0 Authentication successful\r\n')
          else if (line.startsWith('MAIL FROM')) socket.write('250 2.1.0 Ok\r\n')
          else if (line.startsWith('RCPT TO')) socket.write('250 2.1.5 Ok\r\n')
          else if (line === 'DATA') {
            inData = true
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n')
            break
          } else if (line === 'QUIT') socket.write('221 2.0.0 Bye\r\n')
          nl = buf.indexOf('\r\n')
        }
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as net.AddressInfo

    try {
      const transport = new SmtpReportMailTransport({
        host: '127.0.0.1',
        port: address.port,
        secure: false,
        allowInsecurePlaintext: true,
        user: 'mailer',
        pass: 'secret',
        from: 'Task Sprite <reports@example.com>'
      })
      const result = await transport.send({
        to: 'alice@example.com',
        subject: 'Task Sprite 周报｜2026/11/23–11/29',
        html: '<p>中文 HTML</p>',
        text: '中文纯文本'
      })
      expect(result.transport).toBe('smtp')
      expect(commands.some(c => c.startsWith('AUTH PLAIN '))).toBe(true)
      expect(commands).toContain('MAIL FROM:<reports@example.com>')
      expect(commands).toContain('RCPT TO:<alice@example.com>')
      expect(receivedData).toContain('Content-Type: multipart/alternative;')
      expect(receivedData).toContain('Content-Type: text/plain; charset=UTF-8')
      expect(receivedData).toContain('Content-Type: text/html; charset=UTF-8')
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('extracts 163 envelope address, loads optional external env file with redaction, and verifies SMTP AUTH LOGIN without sending mail', async () => {
    expect(extractEmailAddress('Task Sprite <tbtparent@163.com>')).toBe('tbtparent@163.com')
    expect(extractEmailAddress('demo-mailer <sender@example.com>')).toBe('sender@example.com')
    expect(extractEmailAddress('tbtparent@163.com')).toBe('tbtparent@163.com')

    const dir = await mkdtemp(join(tmpdir(), 'task-sprite-smtp-env-'))
    const envFile = join(dir, 'report-smtp.env')
    try {
      await writeFile(envFile, [
        "TASK_SPRITE_MAIL_TRANSPORT='smtp'",
        "TASK_SPRITE_MAIL_SMTP_HOST='smtp.163.com'",
        "TASK_SPRITE_MAIL_SMTP_PORT='465'",
        "TASK_SPRITE_MAIL_SMTP_SECURE='true'",
        "TASK_SPRITE_MAIL_SMTP_USER='sender@example.com'",
        "TASK_SPRITE_MAIL_SMTP_PASS='fixture-only-secret-value'",
        "TASK_SPRITE_MAIL_FROM='demo-mailer <sender@example.com>'"
      ].join('\n'), { mode: 0o600 })

      const summary = describeReportMailConfig({ TASK_SPRITE_MAIL_ENV_FILE: envFile })
      expect(summary).toEqual({
        transport: 'smtp',
        from: 'demo-mailer <sender@example.com>',
        replyTo: null,
        publicUrl: 'https://tbtparent.me',
        envFileLoaded: envFile,
        host: 'smtp.163.com',
        port: 465,
        secure: true,
        user: 'sender@example.com',
        passConfigured: true
      })
      expect(JSON.stringify(summary)).not.toContain('fixture-only-secret-value')

      // Explicit env vars override external file; missing optional file degrades cleanly to mock
      expect(describeReportMailConfig({
        TASK_SPRITE_MAIL_ENV_FILE: envFile,
        TASK_SPRITE_MAIL_TRANSPORT: 'mock'
      }).transport).toBe('mock')
      expect(describeReportMailConfig({
        TASK_SPRITE_MAIL_ENV_FILE: join(dir, 'missing.env')
      })).toMatchObject({ transport: 'mock', envFileLoaded: null })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }

    // Verify AUTH LOGIN + QUIT handshake simulating 163 Coremail capabilities, asserting zero MAIL/RCPT/DATA commands
    const commands: string[] = []
    const server = net.createServer(socket => {
      let step = 0
      let buf = ''
      socket.write('220 163.com Anti-spam GT for Coremail System\r\n')
      socket.on('data', chunk => {
        buf += chunk.toString('utf8')
        let nl = buf.indexOf('\r\n')
        while (nl !== -1) {
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 2)
          commands.push(line)
          if (line.startsWith('EHLO')) {
            socket.write('250-mail\r\n250-AUTH LOGIN PLAIN XOAUTH2\r\n250-AUTH=LOGIN PLAIN XOAUTH2\r\n250 8BITMIME\r\n')
          } else if (line === 'AUTH LOGIN') {
            step = 1
            socket.write('334 dXNlcm5hbWU6\r\n')
          } else if (step === 1) {
            step = 2
            socket.write('334 UGFzc3dvcmQ6\r\n')
          } else if (step === 2) {
            step = 0
            socket.write('235 Authentication successful\r\n')
          } else if (line === 'QUIT') {
            socket.write('221 Bye\r\n')
          }
          nl = buf.indexOf('\r\n')
        }
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as net.AddressInfo

    try {
      const transport = new SmtpReportMailTransport({
        host: '127.0.0.1',
        port: address.port,
        secure: false,
        allowInsecurePlaintext: true,
        user: 'sender@example.com',
        pass: 'fixture-pass',
        from: 'demo-mailer <sender@example.com>'
      })
      const verified = await transport.verifyConnection()
      expect(verified).toMatchObject({
        ok: true,
        authMethod: 'LOGIN',
        envelopeFrom: 'sender@example.com'
      })
      expect(commands[0]).toBe('EHLO tbtparent.me')
      expect(commands).toContain('AUTH LOGIN')
      expect(commands).toContain('QUIT')
      expect(commands.some(c => /^(MAIL FROM|RCPT TO|DATA)\b/i.test(c))).toBe(false)
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})
