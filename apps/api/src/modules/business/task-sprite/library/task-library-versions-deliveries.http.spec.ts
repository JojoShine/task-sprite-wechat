import 'reflect-metadata'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { INestApplication } from '@nestjs/common'
import { PrismaPg } from '@prisma/adapter-pg'
import type {
  CompleteLibraryUploadResponse,
  InitLibraryUploadResponse,
  LibraryArtifactDetail,
  LibraryDeliverySummary,
  PublicLibraryDeliveryResponse,
  RestoreLibraryVersionResponse
} from '@template/contracts'
import { PrismaClient } from '../../../../generated/prisma/client.js'
import { PRISMA } from '../../../../common/database/prisma.provider.js'
import { AccessGuard } from '../../../auth/access.guard.js'
import { hashToken } from '../../../auth/session.service.js'
import { TaskDeviceService } from '../task-device.service.js'
import { TaskSyncGuard } from '../task-sync.guard.js'
import { LibraryPreviewService } from './library-preview.service.js'
import { LibraryStorageConfigService } from './library-storage-config.service.js'
import { LibraryStorageService } from './library-storage.service.js'
import {
  TaskSpriteLibraryController,
  TaskSpriteLibrarySandboxController,
  TaskSpritePublicDeliveryController
} from './task-library.controller.js'
import { TaskSpriteLibraryService } from './task-library.service.js'

function createLicenseCode(): string {
  return (
    'TS-' +
    Array.from(randomBytes(24), (n) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[n % 32])
      .join('')
      .match(/.{4}/g)!
      .join('-')
  )
}

function sha256Hex(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex')
}

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  'Task Sprite Library HTTP frozen versions & revoked 410 deliveries',
  () => {
    const jwtSecret = 'task-sprite-library-versions-deliveries-secret-32'
    let previousJwtSecret: string | undefined
    let previousStorageMode: string | undefined
    let previousLocalDir: string | undefined

    let localStorageDir = ''
    let prisma: PrismaClient
    let app: INestApplication
    let serverOrigin = ''
    let libraryBaseUrl = ''
    let publicBaseUrl = ''

    let userId = ''
    let accountId = ''
    let deviceToken = ''

    // Versioned markdown artifact
    let docArtifactId = ''
    let docV1Id = ''
    let docV2Id = ''
    const docV1Text = '# Frozen Delivery Doc v1\n\nFROZEN_DOC_V1_SECRET_1111\n'
    const docV2Text = '# Frozen Delivery Doc v2\n\nFROZEN_DOC_V2_SECRET_2222\n'
    const docV3Text = '# Live Doc v3\n\nLIVE_DOC_V3_SECRET_3333\n'

    // HTML prototype artifact with relative app.js
    let htmlArtifactId = ''
    let htmlV1Id = ''
    const htmlV1Body =
      '<!doctype html><html><head><script src="./app.js"></script></head><body>FROZEN_HTML_V1_SECRET_4444</body></html>'
    const htmlV1Js = 'window.__FROZEN_JS__ = "FROZEN_APPJS_V1_SECRET_5555";'
    const htmlV2Body =
      '<!doctype html><html><head><script src="./app.js"></script></head><body>MUTATED_HTML_V2_SECRET_6666</body></html>'
    const htmlV2Js = 'window.__FROZEN_JS__ = "MUTATED_APPJS_V2_SECRET_7777";'

    // Delivery state
    let deliveryId = ''
    let deliveryToken = ''
    let deliveryDocItemId = ''
    let deliveryHtmlItemId = ''

    async function apiJson(
      path: string,
      options: { method?: string; body?: unknown } = {}
    ): Promise<Response> {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${deviceToken}`,
        'X-Task-Sprite-Account': accountId
      }
      if (options.body !== undefined) {
        headers['Content-Type'] = 'application/json'
      }
      return fetch(`${libraryBaseUrl}${path}`, {
        method: options.method ?? 'GET',
        headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) })
      })
    }

    async function apiBinary(
      path: string,
      body: Buffer | string,
      contentType = 'application/octet-stream'
    ): Promise<Response> {
      const payload = typeof body === 'string' ? body : new Uint8Array(body)
      return fetch(`${libraryBaseUrl}${path}`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${deviceToken}`,
          'X-Task-Sprite-Account': accountId,
          'Content-Type': contentType
        },
        body: payload
      })
    }

    beforeAll(async () => {
      previousJwtSecret = process.env.JWT_SECRET
      previousStorageMode = process.env.TASK_SPRITE_LIBRARY_STORAGE
      previousLocalDir = process.env.TASK_SPRITE_LIBRARY_LOCAL_DIR

      localStorageDir = await mkdtemp(join(tmpdir(), 'ts-lib-ver-del-'))
      process.env.JWT_SECRET = jwtSecret
      process.env.TASK_SPRITE_LIBRARY_STORAGE = 'local'
      process.env.TASK_SPRITE_LIBRARY_LOCAL_DIR = localStorageDir

      prisma = new PrismaClient({
        adapter: new PrismaPg({ connectionString: process.env.TEST_DATABASE_URL! })
      })

      const user = await prisma.user.create({
        data: { wechatOpenId: `lib-ver-del-${randomUUID()}` }
      })
      userId = user.id
      accountId = randomUUID()
      const code = createLicenseCode()

      await prisma.taskSpriteAccount.create({ data: { userId: accountId } })
      await prisma.taskSpriteLicense.create({
        data: {
          accountId,
          codeHash: hashToken(code.replace(/-/g, '')),
          codeHint: code.slice(-4),
          expiresAt: new Date(Date.now() + 86_400_000)
        }
      })

      @Module({
        controllers: [
          TaskSpriteLibraryController,
          TaskSpriteLibrarySandboxController,
          TaskSpritePublicDeliveryController
        ],
        providers: [
          AccessGuard,
          TaskSyncGuard,
          TaskDeviceService,
          LibraryStorageService,
          LibraryStorageConfigService,
          LibraryPreviewService,
          TaskSpriteLibraryService,
          { provide: PRISMA, useValue: prisma }
        ]
      })
      class LibraryVersionsDeliveriesTestModule {}

      app = await NestFactory.create(LibraryVersionsDeliveriesTestModule, { logger: false })
      await app.listen(0, '127.0.0.1')
      serverOrigin = await app.getUrl()
      libraryBaseUrl = `${serverOrigin}/task-sprite/library`
      publicBaseUrl = `${serverOrigin}/task-sprite/public/deliveries`

      const devices = app.get(TaskDeviceService)
      await devices.claim(userId, { code })
      const activated = await devices.activate({
        code,
        installationId: randomUUID(),
        deviceName: 'Frozen Delivery Smoke Desktop'
      })
      deviceToken = activated.deviceToken
    }, 30_000)

    afterAll(async () => {
      if (app) {
        await app.close()
      }
      if (prisma) {
        await prisma.taskSpriteAccount.deleteMany({
          where: { userId: accountId }
        })
        await prisma.user.deleteMany({
          where: { id: userId }
        })
        await prisma.$disconnect()
      }
      if (localStorageDir) {
        await rm(localStorageDir, { recursive: true, force: true })
      }
      if (previousJwtSecret === undefined) delete process.env.JWT_SECRET
      else process.env.JWT_SECRET = previousJwtSecret
      if (previousStorageMode === undefined) delete process.env.TASK_SPRITE_LIBRARY_STORAGE
      else process.env.TASK_SPRITE_LIBRARY_STORAGE = previousStorageMode
      if (previousLocalDir === undefined) delete process.env.TASK_SPRITE_LIBRARY_LOCAL_DIR
      else process.env.TASK_SPRITE_LIBRARY_LOCAL_DIR = previousLocalDir
    })

    it('1. uploads v1 -> v2 (doc + HTML prototype with app.js), creates frozen delivery locked to v1, mutates/restores versions, and proves public delivery strictly serves frozen v1 with strict CSP', async () => {
      // Upload doc v1
      const docV1Buf = Buffer.from(docV1Text, 'utf8')
      const initDocV1 = await apiJson('/uploads/init', {
        method: 'POST',
        body: {
          title: '交付需求文档',
          description: '初始版本说明',
          projectTag: '交付项目Alpha',
          fileName: 'spec-v1.md',
          sizeBytes: docV1Buf.length
        }
      })
      expect(initDocV1.status).toBe(201)
      const docV1Init = (await initDocV1.json()) as InitLibraryUploadResponse
      docArtifactId = docV1Init.artifactId
      docV1Id = docV1Init.versionId
      expect(docV1Init.versionNumber).toBe(1)

      expect(
        (await apiBinary(`/uploads/${docV1Id}/content`, docV1Buf, 'text/markdown; charset=utf-8')).status
      ).toBe(200)
      const completeDocV1 = await apiJson(`/uploads/${docV1Id}/complete`, {
        method: 'POST',
        body: { sha256: sha256Hex(docV1Buf) }
      })
      expect(completeDocV1.status).toBe(201)

      // Upload doc v2 (artifact current version moves to v2)
      const docV2Buf = Buffer.from(docV2Text, 'utf8')
      const initDocV2 = await apiJson('/uploads/init', {
        method: 'POST',
        body: {
          artifactId: docArtifactId,
          fileName: 'spec-v2.md',
          sizeBytes: docV2Buf.length
        }
      })
      expect(initDocV2.status).toBe(201)
      const docV2Init = (await initDocV2.json()) as InitLibraryUploadResponse
      docV2Id = docV2Init.versionId
      expect(docV2Init.versionNumber).toBe(2)

      expect(
        (await apiBinary(`/uploads/${docV2Id}/content`, docV2Buf, 'text/markdown; charset=utf-8')).status
      ).toBe(200)
      const completeDocV2 = await apiJson(`/uploads/${docV2Id}/complete`, {
        method: 'POST',
        body: { sha256: sha256Hex(docV2Buf) }
      })
      expect(completeDocV2.status).toBe(201)
      const docV2Done = (await completeDocV2.json()) as CompleteLibraryUploadResponse
      expect(docV2Done.artifact.currentVersionNumber).toBe(2)

      // Upload HTML prototype v1 with sibling relative app.js
      const htmlV1Buf = Buffer.from(htmlV1Body, 'utf8')
      const initHtmlV1 = await apiJson('/uploads/init', {
        method: 'POST',
        body: {
          title: '交互原型',
          description: '冻结原型 v1',
          projectTag: '交付项目Alpha',
          fileName: 'index.html',
          uploadMode: 'html_files',
          htmlEntryPath: 'index.html',
          sizeBytes: htmlV1Buf.length
        }
      })
      expect(initHtmlV1.status).toBe(201)
      const htmlV1Init = (await initHtmlV1.json()) as InitLibraryUploadResponse
      htmlArtifactId = htmlV1Init.artifactId
      htmlV1Id = htmlV1Init.versionId
      expect(htmlV1Init.versionNumber).toBe(1)

      expect(
        (await apiBinary(`/uploads/${htmlV1Id}/content`, htmlV1Buf, 'text/html; charset=utf-8')).status
      ).toBe(200)
      expect(
        (
          await apiBinary(
            `/uploads/${htmlV1Id}/assets/app.js`,
            Buffer.from(htmlV1Js, 'utf8'),
            'text/javascript; charset=utf-8'
          )
        ).status
      ).toBe(200)
      expect(
        (
          await apiJson(`/uploads/${htmlV1Id}/complete`, {
            method: 'POST',
            body: { sha256: sha256Hex(htmlV1Buf) }
          })
        ).status
      ).toBe(201)

      // Create frozen selection delivery locking doc to v1 (even though current is v2) + HTML v1 in custom order
      const createDeliveryRes = await apiJson('/deliveries', {
        method: 'POST',
        body: {
          title: 'Alpha 里程碑冻结交付',
          note: '锁定文档 v1 与原型 v1',
          scopeType: 'selection',
          items: [
            { artifactId: htmlArtifactId, versionId: htmlV1Id },
            { artifactId: docArtifactId, versionId: docV1Id }
          ]
        }
      })
      expect(createDeliveryRes.status).toBe(201)
      const createdDelivery = (await createDeliveryRes.json()) as LibraryDeliverySummary
      deliveryId = createdDelivery.id
      deliveryToken = createdDelivery.token
      expect(createdDelivery.status).toBe('active')
      expect(createdDelivery.items).toHaveLength(2)
      expect(createdDelivery.items[0].sortOrder).toBe(0)
      expect(createdDelivery.items[0].versionId).toBe(htmlV1Id)
      expect(createdDelivery.items[1].sortOrder).toBe(1)
      expect(createdDelivery.items[1].versionId).toBe(docV1Id)
      expect(createdDelivery.items[1].versionNumber).toBe(1)
      deliveryHtmlItemId = createdDelivery.items[0].id
      deliveryDocItemId = createdDelivery.items[1].id

      // Mutate source artifacts AFTER delivery creation:
      // 1) Upload doc v3
      const docV3Buf = Buffer.from(docV3Text, 'utf8')
      const initDocV3 = await apiJson('/uploads/init', {
        method: 'POST',
        body: { artifactId: docArtifactId, fileName: 'spec-v3.md', sizeBytes: docV3Buf.length }
      })
      expect(initDocV3.status).toBe(201)
      const docV3Init = (await initDocV3.json()) as InitLibraryUploadResponse
      expect(docV3Init.versionNumber).toBe(3)
      expect(
        (await apiBinary(`/uploads/${docV3Init.versionId}/content`, docV3Buf, 'text/markdown; charset=utf-8')).status
      ).toBe(200)
      expect(
        (
          await apiJson(`/uploads/${docV3Init.versionId}/complete`, {
            method: 'POST',
            body: { sha256: sha256Hex(docV3Buf) }
          })
        ).status
      ).toBe(201)

      // 2) Restore doc v2 -> creates immutable v4 with restoredFromVersionId === docV2Id
      const restoreRes = await apiJson(`/artifacts/${docArtifactId}/versions/${docV2Id}/restore`, {
        method: 'POST',
        body: { note: '恢复 v2 验证不可变历史' }
      })
      expect(restoreRes.status).toBe(201)
      const restored = (await restoreRes.json()) as RestoreLibraryVersionResponse
      expect(restored.version.versionNumber).toBe(4)
      expect(restored.version.restoredFromVersionId).toBe(docV2Id)
      expect(restored.artifact.currentVersionNumber).toBe(4)

      // 3) Upload HTML v2 with mutated index.html + app.js
      const htmlV2Buf = Buffer.from(htmlV2Body, 'utf8')
      const initHtmlV2 = await apiJson('/uploads/init', {
        method: 'POST',
        body: {
          artifactId: htmlArtifactId,
          fileName: 'index.html',
          uploadMode: 'html_files',
          htmlEntryPath: 'index.html',
          sizeBytes: htmlV2Buf.length
        }
      })
      expect(initHtmlV2.status).toBe(201)
      const htmlV2Init = (await initHtmlV2.json()) as InitLibraryUploadResponse
      expect(htmlV2Init.versionNumber).toBe(2)
      expect(
        (await apiBinary(`/uploads/${htmlV2Init.versionId}/content`, htmlV2Buf, 'text/html; charset=utf-8')).status
      ).toBe(200)
      expect(
        (
          await apiBinary(
            `/uploads/${htmlV2Init.versionId}/assets/app.js`,
            Buffer.from(htmlV2Js, 'utf8'),
            'text/javascript; charset=utf-8'
          )
        ).status
      ).toBe(200)
      expect(
        (
          await apiJson(`/uploads/${htmlV2Init.versionId}/complete`, {
            method: 'POST',
            body: { sha256: sha256Hex(htmlV2Buf) }
          })
        ).status
      ).toBe(201)

      // 4) Rename & soft-delete doc artifact in workspace
      const renameDocRes = await apiJson(`/artifacts/${docArtifactId}`, {
        method: 'PATCH',
        body: { title: '已改名文档', description: '已改名说明' }
      })
      expect(renameDocRes.status).toBe(200)
      expect(((await renameDocRes.json()) as LibraryArtifactDetail).title).toBe('已改名文档')

      const deleteDocRes = await apiJson(`/artifacts/${docArtifactId}`, { method: 'DELETE' })
      expect(deleteDocRes.status).toBe(200)

      // Now access public delivery WITHOUT auth headers and verify strictly frozen v1 snapshots
      const publicManifestRes = await fetch(`${publicBaseUrl}/${deliveryToken}`)
      expect(publicManifestRes.status).toBe(200)
      expect(publicManifestRes.headers.get('x-content-type-options')).toBe('nosniff')
      const manifest = (await publicManifestRes.json()) as PublicLibraryDeliveryResponse
      expect(manifest.title).toBe('Alpha 里程碑冻结交付')
      expect(manifest.items).toHaveLength(2)
      expect(manifest.items[0]).toMatchObject({
        id: deliveryHtmlItemId,
        sortOrder: 0,
        title: '交互原型',
        versionNumber: 1,
        kind: 'html',
        bundleEntryUrl: `/task-sprite/public/deliveries/${deliveryToken}/items/${deliveryHtmlItemId}/bundle/index.html`
      })
      expect(manifest.items[1]).toMatchObject({
        id: deliveryDocItemId,
        sortOrder: 1,
        title: '交付需求文档',
        fileName: 'spec-v1.md',
        versionNumber: 1,
        kind: 'markdown'
      })

      // Public original for locked doc item returns frozen v1 content (not v2/v3/v4)
      const publicDocOriginalRes = await fetch(
        `${publicBaseUrl}/${deliveryToken}/items/${deliveryDocItemId}/original`
      )
      expect(publicDocOriginalRes.status).toBe(200)
      expect(publicDocOriginalRes.headers.get('content-disposition')).toContain('attachment;')
      expect(publicDocOriginalRes.headers.get('x-content-type-options')).toBe('nosniff')
      const publicDocOriginalText = await publicDocOriginalRes.text()
      expect(publicDocOriginalText).toBe(docV1Text)
      expect(publicDocOriginalText).not.toContain('FROZEN_DOC_V2_SECRET_2222')
      expect(publicDocOriginalText).not.toContain('LIVE_DOC_V3_SECRET_3333')

      // Public preview for locked doc item returns frozen v1 content
      const publicDocPreviewRes = await fetch(
        `${publicBaseUrl}/${deliveryToken}/items/${deliveryDocItemId}/preview`
      )
      expect(publicDocPreviewRes.status).toBe(200)
      expect(await publicDocPreviewRes.json()).toMatchObject({
        kind: 'markdown',
        versionId: docV1Id,
        previewStatus: 'ready',
        content: docV1Text
      })

      // Public preview for HTML item returns public bundle entry URL
      const publicHtmlPreviewRes = await fetch(
        `${publicBaseUrl}/${deliveryToken}/items/${deliveryHtmlItemId}/preview`
      )
      expect(publicHtmlPreviewRes.status).toBe(200)
      expect(await publicHtmlPreviewRes.json()).toMatchObject({
        kind: 'html',
        versionId: htmlV1Id,
        previewStatus: 'ready',
        entryPath: 'index.html',
        previewUrl: `/task-sprite/public/deliveries/${deliveryToken}/items/${deliveryHtmlItemId}/bundle/index.html`
      })

      // Public HTML bundle index.html & app.js serve frozen v1 with strict CSP
      const publicHtmlIndexRes = await fetch(
        `${publicBaseUrl}/${deliveryToken}/items/${deliveryHtmlItemId}/bundle/index.html`
      )
      expect(publicHtmlIndexRes.status).toBe(200)
      const htmlCsp = publicHtmlIndexRes.headers.get('content-security-policy') ?? ''
      expect(htmlCsp).toContain("connect-src 'none'")
      expect(htmlCsp).toContain("object-src 'none'")
      expect(htmlCsp).toContain("frame-src 'none'")
      expect(publicHtmlIndexRes.headers.get('x-content-type-options')).toBe('nosniff')
      expect(publicHtmlIndexRes.headers.get('referrer-policy')).toBe('no-referrer')
      const htmlIndexText = await publicHtmlIndexRes.text()
      expect(htmlIndexText).toContain('FROZEN_HTML_V1_SECRET_4444')
      expect(htmlIndexText).not.toContain('MUTATED_HTML_V2_SECRET_6666')

      const publicHtmlJsRes = await fetch(
        `${publicBaseUrl}/${deliveryToken}/items/${deliveryHtmlItemId}/bundle/app.js`
      )
      expect(publicHtmlJsRes.status).toBe(200)
      expect(publicHtmlJsRes.headers.get('content-type')).toContain('javascript')
      expect(publicHtmlJsRes.headers.get('content-security-policy') ?? '').toContain("connect-src 'none'")
      expect(publicHtmlJsRes.headers.get('x-content-type-options')).toBe('nosniff')
      expect(publicHtmlJsRes.headers.get('referrer-policy')).toBe('no-referrer')
      const htmlJsText = await publicHtmlJsRes.text()
      expect(htmlJsText).toContain('FROZEN_APPJS_V1_SECRET_5555')
      expect(htmlJsText).not.toContain('MUTATED_APPJS_V2_SECRET_7777')
    })

    it('2. revokes the delivery and immediately returns 410 with zero content leakage across all public endpoints', async () => {
      const revokeRes = await apiJson(`/deliveries/${deliveryId}/revoke`, {
        method: 'POST'
      })
      expect(revokeRes.status).toBe(201)
      const revoked = (await revokeRes.json()) as LibraryDeliverySummary
      expect(revoked.id).toBe(deliveryId)
      expect(revoked.status).toBe('revoked')
      expect(revoked.revokedAt).not.toBeNull()

      const leakedSecrets = [
        'FROZEN_DOC_V1_SECRET_1111',
        'FROZEN_DOC_V2_SECRET_2222',
        'LIVE_DOC_V3_SECRET_3333',
        'FROZEN_HTML_V1_SECRET_4444',
        'FROZEN_APPJS_V1_SECRET_5555',
        'MUTATED_HTML_V2_SECRET_6666',
        'MUTATED_APPJS_V2_SECRET_7777',
        'Alpha 里程碑冻结交付'
      ]

      const publicEndpoints = [
        `${publicBaseUrl}/${deliveryToken}`,
        `${publicBaseUrl}/${deliveryToken}/items/${deliveryDocItemId}/original`,
        `${publicBaseUrl}/${deliveryToken}/items/${deliveryDocItemId}/preview`,
        `${publicBaseUrl}/${deliveryToken}/items/${deliveryHtmlItemId}/original`,
        `${publicBaseUrl}/${deliveryToken}/items/${deliveryHtmlItemId}/preview`,
        `${publicBaseUrl}/${deliveryToken}/items/${deliveryHtmlItemId}/bundle/index.html`,
        `${publicBaseUrl}/${deliveryToken}/items/${deliveryHtmlItemId}/bundle/app.js`
      ]

      for (const url of publicEndpoints) {
        const res = await fetch(url)
        expect(res.status).toBe(410)
        const body = await res.text()
        for (const secret of leakedSecrets) {
          expect(body).not.toContain(secret)
        }
      }
    })
  }
)
