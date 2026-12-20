import 'reflect-metadata'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { INestApplication } from '@nestjs/common'
import { SignJWT } from 'jose'
import { PrismaPg } from '@prisma/adapter-pg'
import type {
  CompleteLibraryUploadResponse,
  InitLibraryUploadResponse,
  LibraryArtifactDetail,
  LibraryArtifactsListResponse,
  LibraryTag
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
  TaskSpriteLibrarySandboxController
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

describe.skipIf(!process.env.TEST_DATABASE_URL)('Task Sprite Library HTTP workspace isolation', () => {
  const jwtSecret = 'task-sprite-library-isolation-secret-32-chars'
  let previousJwtSecret: string | undefined
  let previousStorageMode: string | undefined
  let previousLocalDir: string | undefined

  let localStorageDir = ''
  let prisma: PrismaClient
  let app: INestApplication
  let serverOrigin = ''
  let baseUrl = ''

  let userAId = ''
  let userBId = ''
  let accountA = ''
  let accountB = ''
  let jwtA = ''
  let jwtB = ''
  let deviceTokenA = ''
  let deviceTokenB = ''

  let aTagId = ''
  let aArtifactId = ''
  let bTagId = ''
  let bArtifactId = ''
  let bVersion1Id = ''
  let aMdArtifactId = ''
  let aMdVersionId = ''
  let aHtmlArtifactId = ''
  let aHtmlVersionId = ''
  let aHtmlSandboxUrl = ''

  async function apiJson(
    path: string,
    options: {
      method?: string
      auth?: string
      accountHeader?: string
      body?: unknown
    } = {}
  ): Promise<Response> {
    const headers: Record<string, string> = {}
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    if (options.auth) {
      headers.Authorization = `Bearer ${options.auth}`
    }
    if (options.accountHeader) {
      headers['X-Task-Sprite-Account'] = options.accountHeader
    }
    return fetch(`${baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) })
    })
  }

  async function apiBinary(
    path: string,
    options: {
      method?: string
      auth?: string
      accountHeader?: string
      contentType?: string
      body: Buffer | string
    }
  ): Promise<Response> {
    const headers: Record<string, string> = {
      'Content-Type': options.contentType ?? 'application/octet-stream'
    }
    if (options.auth) {
      headers.Authorization = `Bearer ${options.auth}`
    }
    if (options.accountHeader) {
      headers['X-Task-Sprite-Account'] = options.accountHeader
    }
    const payload = typeof options.body === 'string' ? options.body : new Uint8Array(options.body)
    return fetch(`${baseUrl}${path}`, {
      method: options.method ?? 'PUT',
      headers,
      body: payload
    })
  }

  beforeAll(async () => {
    previousJwtSecret = process.env.JWT_SECRET
    previousStorageMode = process.env.TASK_SPRITE_LIBRARY_STORAGE
    previousLocalDir = process.env.TASK_SPRITE_LIBRARY_LOCAL_DIR

    localStorageDir = await mkdtemp(join(tmpdir(), 'ts-lib-iso-'))
    process.env.JWT_SECRET = jwtSecret
    process.env.TASK_SPRITE_LIBRARY_STORAGE = 'local'
    process.env.TASK_SPRITE_LIBRARY_LOCAL_DIR = localStorageDir

    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.TEST_DATABASE_URL! })
    })

    const [userA, userB] = await Promise.all([
      prisma.user.create({ data: { wechatOpenId: `lib-iso-a-${randomUUID()}` } }),
      prisma.user.create({ data: { wechatOpenId: `lib-iso-b-${randomUUID()}` } })
    ])
    userAId = userA.id
    userBId = userB.id

    accountA = randomUUID()
    accountB = randomUUID()
    const codeA = createLicenseCode()
    const codeB = createLicenseCode()

    await prisma.taskSpriteAccount.createMany({
      data: [{ userId: accountA }, { userId: accountB }]
    })
    await prisma.taskSpriteLicense.createMany({
      data: [
        {
          accountId: accountA,
          codeHash: hashToken(codeA.replace(/-/g, '')),
          codeHint: codeA.slice(-4),
          expiresAt: new Date(Date.now() + 86_400_000)
        },
        {
          accountId: accountB,
          codeHash: hashToken(codeB.replace(/-/g, '')),
          codeHint: codeB.slice(-4),
          expiresAt: new Date(Date.now() + 86_400_000)
        }
      ]
    })

    @Module({
      controllers: [TaskSpriteLibraryController, TaskSpriteLibrarySandboxController],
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
    class LibraryIsolationTestModule {}

    app = await NestFactory.create(LibraryIsolationTestModule, { logger: false })
    await app.listen(0, '127.0.0.1')
    serverOrigin = await app.getUrl()
    baseUrl = `${serverOrigin}/task-sprite/library`

    const devices = app.get(TaskDeviceService)
    await devices.claim(userAId, { code: codeA })
    await devices.claim(userBId, { code: codeB })
    const activatedA = await devices.activate({
      code: codeA,
      installationId: randomUUID(),
      deviceName: 'Isolation Desktop A'
    })
    const activatedB = await devices.activate({
      code: codeB,
      installationId: randomUUID(),
      deviceName: 'Isolation Desktop B'
    })
    deviceTokenA = activatedA.deviceToken
    deviceTokenB = activatedB.deviceToken

    const key = new TextEncoder().encode(jwtSecret)
    jwtA = await new SignJWT({ token_use: 'miniapp' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userAId)
      .setExpirationTime('10m')
      .sign(key)
    jwtB = await new SignJWT({ token_use: 'miniapp' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userBId)
      .setExpirationTime('10m')
      .sign(key)
  }, 30_000)

  afterAll(async () => {
    if (app) {
      await app.close()
    }
    if (prisma) {
      await prisma.taskSpriteAccount.deleteMany({
        where: { userId: { in: [accountA, accountB].filter(Boolean) } }
      })
      await prisma.user.deleteMany({
        where: { id: { in: [userAId, userBId].filter(Boolean) } }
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

  it('1. allows workspace A and workspace B to create, upload, complete, read, and update their own tags and artifacts', async () => {
    const createTagA = await apiJson('/tags', {
      method: 'POST',
      auth: deviceTokenA,
      accountHeader: accountA,
      body: { name: '工作区A标签' }
    })
    expect(createTagA.status).toBe(201)
    const tagA = (await createTagA.json()) as LibraryTag
    aTagId = tagA.id
    expect(tagA.name).toBe('工作区A标签')

    const contentA = Buffer.from('# Workspace A Spec\n\nConfidential A content.\n', 'utf8')
    const initA = await apiJson('/uploads/init', {
      method: 'POST',
      auth: deviceTokenA,
      accountHeader: accountA,
      body: {
        title: '工作区A产物',
        description: 'A 的初始说明',
        projectTag: '项目A',
        tagIds: [aTagId],
        fileName: 'spec-a.md',
        sizeBytes: contentA.length
      }
    })
    expect(initA.status).toBe(201)
    const initAData = (await initA.json()) as InitLibraryUploadResponse
    aArtifactId = initAData.artifactId
    expect(initAData.versionNumber).toBe(1)
    expect(initAData.storageMode).toBe('local')

    const putContentA = await apiBinary(`/uploads/${initAData.versionId}/content`, {
      method: 'PUT',
      auth: deviceTokenA,
      accountHeader: accountA,
      contentType: 'text/markdown; charset=utf-8',
      body: contentA
    })
    expect(putContentA.status).toBe(200)
    expect(await putContentA.json()).toEqual({
      versionId: initAData.versionId,
      sizeBytes: contentA.length,
      sha256: sha256Hex(contentA)
    })

    const completeA = await apiJson(`/uploads/${initAData.versionId}/complete`, {
      method: 'POST',
      auth: deviceTokenA,
      accountHeader: accountA,
      body: { sha256: sha256Hex(contentA) }
    })
    expect(completeA.status).toBe(201)
    const completeAData = (await completeA.json()) as CompleteLibraryUploadResponse
    expect(completeAData.artifact.currentVersionId).toBe(initAData.versionId)
    expect(completeAData.artifact.currentVersionNumber).toBe(1)
    expect(completeAData.version.uploadStatus).toBe('ready')
    expect(completeAData.version.previewStatus).toBe('ready')

    const listTagsA = await apiJson('/tags', { auth: jwtA, accountHeader: accountA })
    expect(listTagsA.status).toBe(200)
    expect(((await listTagsA.json()) as { tags: LibraryTag[] }).tags.map((t) => t.id)).toContain(aTagId)

    const listArtifactsA = await apiJson('/artifacts', { auth: jwtA, accountHeader: accountA })
    expect(listArtifactsA.status).toBe(200)
    expect(((await listArtifactsA.json()) as LibraryArtifactsListResponse).artifacts.map((a) => a.id)).toContain(
      aArtifactId
    )

    const getArtifactA = await apiJson(`/artifacts/${aArtifactId}`, {
      auth: deviceTokenA,
      accountHeader: accountA
    })
    expect(getArtifactA.status).toBe(200)
    expect(((await getArtifactA.json()) as LibraryArtifactDetail).title).toBe('工作区A产物')

    const patchArtifactA = await apiJson(`/artifacts/${aArtifactId}`, {
      method: 'PATCH',
      auth: deviceTokenA,
      accountHeader: accountA,
      body: { title: '工作区A产物-已更新', description: 'A 的更新说明' }
    })
    expect(patchArtifactA.status).toBe(200)
    expect((await patchArtifactA.json()) as LibraryArtifactDetail).toMatchObject({
      id: aArtifactId,
      title: '工作区A产物-已更新',
      description: 'A 的更新说明'
    })

    const patchTagA = await apiJson(`/tags/${aTagId}`, {
      method: 'PATCH',
      auth: deviceTokenA,
      accountHeader: accountA,
      body: { name: '工作区A标签-重命名' }
    })
    expect(patchTagA.status).toBe(200)
    expect(((await patchTagA.json()) as LibraryTag).name).toBe('工作区A标签-重命名')

    // Workspace B creates its own tag and artifact and reads them back
    const createTagB = await apiJson('/tags', {
      method: 'POST',
      auth: deviceTokenB,
      accountHeader: accountB,
      body: { name: '工作区B标签' }
    })
    expect(createTagB.status).toBe(201)
    const tagB = (await createTagB.json()) as LibraryTag
    bTagId = tagB.id

    const contentB = Buffer.from('# Workspace B Report\n\nConfidential B content.\n', 'utf8')
    const initB = await apiJson('/uploads/init', {
      method: 'POST',
      auth: deviceTokenB,
      accountHeader: accountB,
      body: {
        title: '工作区B产物',
        description: 'B 的受保护说明',
        projectTag: '项目B',
        tagIds: [bTagId],
        fileName: 'report-b.md',
        sizeBytes: contentB.length
      }
    })
    expect(initB.status).toBe(201)
    const initBData = (await initB.json()) as InitLibraryUploadResponse
    bArtifactId = initBData.artifactId
    bVersion1Id = initBData.versionId

    const putContentB = await apiBinary(`/uploads/${bVersion1Id}/content`, {
      method: 'PUT',
      auth: deviceTokenB,
      accountHeader: accountB,
      contentType: 'text/markdown; charset=utf-8',
      body: contentB
    })
    expect(putContentB.status).toBe(200)

    const completeB = await apiJson(`/uploads/${bVersion1Id}/complete`, {
      method: 'POST',
      auth: deviceTokenB,
      accountHeader: accountB,
      body: { sha256: sha256Hex(contentB) }
    })
    expect(completeB.status).toBe(201)

    const getArtifactB = await apiJson(`/artifacts/${bArtifactId}`, {
      auth: jwtB,
      accountHeader: accountB
    })
    expect(getArtifactB.status).toBe(200)
    expect((await getArtifactB.json()) as LibraryArtifactDetail).toMatchObject({
      id: bArtifactId,
      title: '工作区B产物',
      description: 'B 的受保护说明',
      currentVersionId: bVersion1Id
    })
  })

  it('2. isolates artifact and tag listings strictly by workspace', async () => {
    const aArtifactsRes = await apiJson('/artifacts', { auth: deviceTokenA, accountHeader: accountA })
    expect(aArtifactsRes.status).toBe(200)
    const aArtifactIds = ((await aArtifactsRes.json()) as LibraryArtifactsListResponse).artifacts.map((a) => a.id)
    expect(aArtifactIds).toEqual([aArtifactId])
    expect(aArtifactIds).not.toContain(bArtifactId)

    const aTagsRes = await apiJson('/tags', { auth: deviceTokenA, accountHeader: accountA })
    expect(aTagsRes.status).toBe(200)
    const aTagIds = ((await aTagsRes.json()) as { tags: LibraryTag[] }).tags.map((t) => t.id)
    expect(aTagIds).toEqual([aTagId])
    expect(aTagIds).not.toContain(bTagId)

    const bArtifactsRes = await apiJson('/artifacts', { auth: deviceTokenB, accountHeader: accountB })
    expect(bArtifactsRes.status).toBe(200)
    const bArtifactIds = ((await bArtifactsRes.json()) as LibraryArtifactsListResponse).artifacts.map((a) => a.id)
    expect(bArtifactIds).toEqual([bArtifactId])
    expect(bArtifactIds).not.toContain(aArtifactId)

    const bTagsRes = await apiJson('/tags', { auth: deviceTokenB, accountHeader: accountB })
    expect(bTagsRes.status).toBe(200)
    const bTagIds = ((await bTagsRes.json()) as { tags: LibraryTag[] }).tags.map((t) => t.id)
    expect(bTagIds).toEqual([bTagId])
    expect(bTagIds).not.toContain(aTagId)
  })

  it('3. rejects cross-workspace artifact GET/PATCH/DELETE and leaves workspace B artifact intact', async () => {
    const crossGet = await apiJson(`/artifacts/${bArtifactId}`, {
      auth: deviceTokenA,
      accountHeader: accountA
    })
    expect(crossGet.status).toBe(404)

    const crossPatch = await apiJson(`/artifacts/${bArtifactId}`, {
      method: 'PATCH',
      auth: deviceTokenA,
      accountHeader: accountA,
      body: { title: '被A篡改的标题', description: '被A篡改的说明' }
    })
    expect(crossPatch.status).toBe(404)

    const crossDelete = await apiJson(`/artifacts/${bArtifactId}`, {
      method: 'DELETE',
      auth: deviceTokenA,
      accountHeader: accountA
    })
    expect(crossDelete.status).toBe(404)

    // Verify B's artifact is completely untouched and not soft-deleted
    const verifyB = await apiJson(`/artifacts/${bArtifactId}`, {
      auth: deviceTokenB,
      accountHeader: accountB
    })
    expect(verifyB.status).toBe(200)
    expect((await verifyB.json()) as LibraryArtifactDetail).toMatchObject({
      id: bArtifactId,
      title: '工作区B产物',
      description: 'B 的受保护说明',
      projectTag: '项目B',
      currentVersionId: bVersion1Id,
      currentVersionNumber: 1,
      deletedAt: null
    })
  })

  it('4. rejects cross-workspace tag PATCH/DELETE and foreign tagIds binding, leaving workspace B tag intact', async () => {
    const crossPatchTag = await apiJson(`/tags/${bTagId}`, {
      method: 'PATCH',
      auth: deviceTokenA,
      accountHeader: accountA,
      body: { name: '被A篡改的标签' }
    })
    expect(crossPatchTag.status).toBe(404)

    const crossDeleteTag = await apiJson(`/tags/${bTagId}`, {
      method: 'DELETE',
      auth: deviceTokenA,
      accountHeader: accountA
    })
    expect(crossDeleteTag.status).toBe(404)

    const crossAttachTag = await apiJson(`/artifacts/${aArtifactId}`, {
      method: 'PATCH',
      auth: deviceTokenA,
      accountHeader: accountA,
      body: { tagIds: [bTagId] }
    })
    expect(crossAttachTag.status).toBe(400)

    const crossInitWithForeignTag = await apiJson('/uploads/init', {
      method: 'POST',
      auth: deviceTokenA,
      accountHeader: accountA,
      body: {
        fileName: 'foreign-tag-attempt.md',
        tagIds: [bTagId]
      }
    })
    expect(crossInitWithForeignTag.status).toBe(400)

    // Verify B's tag still exists and its name is unchanged
    const verifyBTags = await apiJson('/tags', { auth: deviceTokenB, accountHeader: accountB })
    expect(verifyBTags.status).toBe(200)
    const bTags = ((await verifyBTags.json()) as { tags: LibraryTag[] }).tags
    expect(bTags).toHaveLength(1)
    expect(bTags[0]).toMatchObject({ id: bTagId, name: '工作区B标签' })
  })

  it('5. rejects workspace A credentials paired with X-Task-Sprite-Account header of workspace B with 403', async () => {
    for (const token of [deviceTokenA, jwtA]) {
      const getArtifacts = await apiJson('/artifacts', {
        auth: token,
        accountHeader: accountB
      })
      expect(getArtifacts.status).toBe(403)

      const getTags = await apiJson('/tags', {
        auth: token,
        accountHeader: accountB
      })
      expect(getTags.status).toBe(403)

      const initUpload = await apiJson('/uploads/init', {
        method: 'POST',
        auth: token,
        accountHeader: accountB,
        body: { fileName: 'spoofed-account.md' }
      })
      expect(initUpload.status).toBe(403)
    }
  })

  it('6. rejects cross-workspace upload lifecycle calls while allowing workspace B to finish or abort its own uploads', async () => {
    // A tries to initialize a new version on B's artifact
    const crossInitVersion = await apiJson('/uploads/init', {
      method: 'POST',
      auth: deviceTokenA,
      accountHeader: accountA,
      body: {
        artifactId: bArtifactId,
        fileName: 'hijack-v2.md'
      }
    })
    expect(crossInitVersion.status).toBe(404)

    // B initializes an uploading HTML multi-file version (v2) on bArtifactId
    const bInitV2 = await apiJson('/uploads/init', {
      method: 'POST',
      auth: deviceTokenB,
      accountHeader: accountB,
      body: {
        artifactId: bArtifactId,
        fileName: 'index.html',
        uploadMode: 'html_files',
        htmlEntryPath: 'index.html'
      }
    })
    expect(bInitV2.status).toBe(201)
    const bV2 = (await bInitV2.json()) as InitLibraryUploadResponse
    expect(bV2.versionNumber).toBe(2)

    // A tries to upload content, upload asset, complete, and abort B's uploading version
    const crossPutContent = await apiBinary(`/uploads/${bV2.versionId}/content`, {
      method: 'PUT',
      auth: deviceTokenA,
      accountHeader: accountA,
      contentType: 'text/html; charset=utf-8',
      body: Buffer.from('<h1>Malicious A</h1>', 'utf8')
    })
    expect(crossPutContent.status).toBe(404)

    const crossPutAsset = await apiBinary(`/uploads/${bV2.versionId}/assets/js/evil.js`, {
      method: 'PUT',
      auth: deviceTokenA,
      accountHeader: accountA,
      contentType: 'text/javascript; charset=utf-8',
      body: Buffer.from('console.log("evil")', 'utf8')
    })
    expect(crossPutAsset.status).toBe(404)

    const crossComplete = await apiJson(`/uploads/${bV2.versionId}/complete`, {
      method: 'POST',
      auth: deviceTokenA,
      accountHeader: accountA,
      body: {}
    })
    expect(crossComplete.status).toBe(404)

    const crossAbort = await apiJson(`/uploads/${bV2.versionId}/abort`, {
      method: 'POST',
      auth: deviceTokenA,
      accountHeader: accountA
    })
    expect(crossAbort.status).toBe(404)

    // B can still upload content, asset, and complete its v2 normally
    const htmlB = Buffer.from('<!doctype html><html><body><h1>Workspace B v2</h1></body></html>', 'utf8')
    const bPutContent = await apiBinary(`/uploads/${bV2.versionId}/content`, {
      method: 'PUT',
      auth: deviceTokenB,
      accountHeader: accountB,
      contentType: 'text/html; charset=utf-8',
      body: htmlB
    })
    expect(bPutContent.status).toBe(200)

    const bPutAsset = await apiBinary(`/uploads/${bV2.versionId}/assets/css/site.css`, {
      method: 'PUT',
      auth: deviceTokenB,
      accountHeader: accountB,
      contentType: 'text/css; charset=utf-8',
      body: Buffer.from('body { color: #222; }', 'utf8')
    })
    expect(bPutAsset.status).toBe(200)

    const bCompleteV2 = await apiJson(`/uploads/${bV2.versionId}/complete`, {
      method: 'POST',
      auth: deviceTokenB,
      accountHeader: accountB,
      body: { sha256: sha256Hex(htmlB) }
    })
    expect(bCompleteV2.status).toBe(201)
    const bCompletedV2 = (await bCompleteV2.json()) as CompleteLibraryUploadResponse
    expect(bCompletedV2.artifact.currentVersionId).toBe(bV2.versionId)
    expect(bCompletedV2.artifact.currentVersionNumber).toBe(2)
    expect(bCompletedV2.version.uploadStatus).toBe('ready')
    expect(bCompletedV2.version.previewStatus).toBe('ready')

    // B initializes v3, A cannot abort it, then B aborts it cleanly
    const bInitV3 = await apiJson('/uploads/init', {
      method: 'POST',
      auth: deviceTokenB,
      accountHeader: accountB,
      body: {
        artifactId: bArtifactId,
        fileName: 'draft-v3.md'
      }
    })
    expect(bInitV3.status).toBe(201)
    const bV3 = (await bInitV3.json()) as InitLibraryUploadResponse

    const crossAbortV3 = await apiJson(`/uploads/${bV3.versionId}/abort`, {
      method: 'POST',
      auth: deviceTokenA,
      accountHeader: accountA
    })
    expect(crossAbortV3.status).toBe(404)

    const bAbortV3 = await apiJson(`/uploads/${bV3.versionId}/abort`, {
      method: 'POST',
      auth: deviceTokenB,
      accountHeader: accountB
    })
    expect(bAbortV3.status).toBe(201)
    expect(await bAbortV3.json()).toEqual({
      aborted: true,
      versionId: bV3.versionId,
      artifactId: bArtifactId
    })
  })

  it('7. allows workspace A to download originals, fetch previews, retry previews, and load HTML sandbox bundles with strict security headers', async () => {
    const mdText = '# Workspace A Secret Spec\n\nPayload: SECRET_A_MD_PAYLOAD_9876\n'
    const mdBuffer = Buffer.from(mdText, 'utf8')
    const initMd = await apiJson('/uploads/init', {
      method: 'POST',
      auth: deviceTokenA,
      accountHeader: accountA,
      body: {
        title: 'A 机密文档',
        fileName: 'secret-a.md',
        sizeBytes: mdBuffer.length
      }
    })
    expect(initMd.status).toBe(201)
    const mdInitData = (await initMd.json()) as InitLibraryUploadResponse
    aMdArtifactId = mdInitData.artifactId
    aMdVersionId = mdInitData.versionId

    const putMd = await apiBinary(`/uploads/${aMdVersionId}/content`, {
      method: 'PUT',
      auth: deviceTokenA,
      accountHeader: accountA,
      contentType: 'text/markdown; charset=utf-8',
      body: mdBuffer
    })
    expect(putMd.status).toBe(200)

    const completeMd = await apiJson(`/uploads/${aMdVersionId}/complete`, {
      method: 'POST',
      auth: deviceTokenA,
      accountHeader: accountA,
      body: { sha256: sha256Hex(mdBuffer) }
    })
    expect(completeMd.status).toBe(201)

    // Download original
    const downloadMd = await apiJson(`/artifacts/${aMdArtifactId}/versions/${aMdVersionId}/original`, {
      auth: deviceTokenA,
      accountHeader: accountA
    })
    expect(downloadMd.status).toBe(200)
    expect(downloadMd.headers.get('content-disposition')).toContain('attachment;')
    expect(downloadMd.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await downloadMd.text()).toBe(mdText)

    // Preview markdown
    const previewMd = await apiJson(`/artifacts/${aMdArtifactId}/versions/${aMdVersionId}/preview`, {
      auth: deviceTokenA,
      accountHeader: accountA
    })
    expect(previewMd.status).toBe(200)
    expect(previewMd.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await previewMd.json()).toMatchObject({
      kind: 'markdown',
      versionId: aMdVersionId,
      previewStatus: 'ready',
      content: mdText
    })

    // Retry preview
    const retryMd = await apiJson(`/artifacts/${aMdArtifactId}/versions/${aMdVersionId}/retry-preview`, {
      method: 'POST',
      auth: deviceTokenA,
      accountHeader: accountA
    })
    expect(retryMd.status).toBe(201)
    expect(await retryMd.json()).toMatchObject({
      id: aMdVersionId,
      previewStatus: 'ready'
    })

    // Upload HTML prototype with relative app.js dependency
    const htmlBody =
      '<!doctype html><html><head><script src="./app.js"></script></head><body>SECRET_A_HTML_9876</body></html>'
    const appJsBody = 'window.__APP_MARKER__ = "SECRET_A_APPJS_9876";'
    const htmlBuffer = Buffer.from(htmlBody, 'utf8')

    const initHtml = await apiJson('/uploads/init', {
      method: 'POST',
      auth: deviceTokenA,
      accountHeader: accountA,
      body: {
        title: 'A 交互原型',
        fileName: 'index.html',
        uploadMode: 'html_files',
        htmlEntryPath: 'index.html',
        sizeBytes: htmlBuffer.length
      }
    })
    expect(initHtml.status).toBe(201)
    const htmlInitData = (await initHtml.json()) as InitLibraryUploadResponse
    aHtmlArtifactId = htmlInitData.artifactId
    aHtmlVersionId = htmlInitData.versionId

    expect(
      (
        await apiBinary(`/uploads/${aHtmlVersionId}/content`, {
          method: 'PUT',
          auth: deviceTokenA,
          accountHeader: accountA,
          contentType: 'text/html; charset=utf-8',
          body: htmlBuffer
        })
      ).status
    ).toBe(200)

    expect(
      (
        await apiBinary(`/uploads/${aHtmlVersionId}/assets/app.js`, {
          method: 'PUT',
          auth: deviceTokenA,
          accountHeader: accountA,
          contentType: 'text/javascript; charset=utf-8',
          body: Buffer.from(appJsBody, 'utf8')
        })
      ).status
    ).toBe(200)

    expect(
      (
        await apiJson(`/uploads/${aHtmlVersionId}/complete`, {
          method: 'POST',
          auth: deviceTokenA,
          accountHeader: accountA,
          body: { sha256: sha256Hex(htmlBuffer) }
        })
      ).status
    ).toBe(201)

    // Get HTML preview sandbox URL
    const previewHtml = await apiJson(`/artifacts/${aHtmlArtifactId}/versions/${aHtmlVersionId}/preview`, {
      auth: deviceTokenA,
      accountHeader: accountA
    })
    expect(previewHtml.status).toBe(200)
    const previewHtmlJson = (await previewHtml.json()) as {
      kind: string
      previewStatus: string
      previewUrl: string
      sandboxUrl: string
      entryPath: string
    }
    expect(previewHtmlJson).toMatchObject({
      kind: 'html',
      previewStatus: 'ready',
      entryPath: 'index.html'
    })
    expect(previewHtmlJson.sandboxUrl).toBe(previewHtmlJson.previewUrl)
    expect(previewHtmlJson.sandboxUrl).toMatch(/^\/task-sprite\/library\/preview-sandbox\/[^/]+\/bundle\/index\.html$/)
    aHtmlSandboxUrl = previewHtmlJson.sandboxUrl

    // Fetch sandbox entry HTML without auth headers
    const sandboxEntryRes = await fetch(`${serverOrigin}${aHtmlSandboxUrl}`)
    expect(sandboxEntryRes.status).toBe(200)
    const entryCsp = sandboxEntryRes.headers.get('content-security-policy') ?? ''
    expect(entryCsp).toContain("connect-src 'none'")
    expect(entryCsp).toContain("object-src 'none'")
    expect(entryCsp).toContain("frame-src 'none'")
    expect(sandboxEntryRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect(sandboxEntryRes.headers.get('referrer-policy')).toBe('no-referrer')
    expect(sandboxEntryRes.headers.get('cache-control')).toBe('private, no-store')
    expect(await sandboxEntryRes.text()).toContain('SECRET_A_HTML_9876')

    // Fetch sibling relative dependency app.js under the same sandbox bundle path
    const sandboxAppJsUrl = aHtmlSandboxUrl.replace(/\/index\.html$/, '/app.js')
    const sandboxJsRes = await fetch(`${serverOrigin}${sandboxAppJsUrl}`)
    expect(sandboxJsRes.status).toBe(200)
    expect(sandboxJsRes.headers.get('content-type')).toContain('javascript')
    expect(sandboxJsRes.headers.get('content-security-policy') ?? '').toContain("connect-src 'none'")
    expect(sandboxJsRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect(sandboxJsRes.headers.get('referrer-policy')).toBe('no-referrer')
    expect(await sandboxJsRes.text()).toContain('SECRET_A_APPJS_9876')
  })

  it('8. blocks workspace B and tampered/traversal sandbox requests from reading any workspace A file content', async () => {
    const assertNoFileSecrets = (body: string) => {
      expect(body).not.toContain('SECRET_A_MD_PAYLOAD_9876')
      expect(body).not.toContain('SECRET_A_HTML_9876')
      expect(body).not.toContain('SECRET_A_APPJS_9876')
    }
    const assertNoSecretsOrSandboxToken = (body: string) => {
      assertNoFileSecrets(body)
      expect(body).not.toContain('preview-sandbox')
    }

    // B with own valid credentials cannot access A's original, preview, or retry-preview
    const crossChecks: Array<{ path: string; method?: string }> = [
      { path: `/artifacts/${aMdArtifactId}/versions/${aMdVersionId}/original` },
      { path: `/artifacts/${aMdArtifactId}/versions/${aMdVersionId}/preview` },
      { path: `/artifacts/${aMdArtifactId}/versions/${aMdVersionId}/retry-preview`, method: 'POST' },
      { path: `/artifacts/${aHtmlArtifactId}/versions/${aHtmlVersionId}/original` },
      { path: `/artifacts/${aHtmlArtifactId}/versions/${aHtmlVersionId}/preview` }
    ]
    for (const check of crossChecks) {
      const res = await apiJson(check.path, {
        method: check.method ?? 'GET',
        auth: deviceTokenB,
        accountHeader: accountB
      })
      expect(res.status).toBe(404)
      assertNoSecretsOrSandboxToken(await res.text())
    }

    // B with device token or JWT + spoofed X-Task-Sprite-Account: accountA gets 403 and no secrets
    for (const token of [deviceTokenB, jwtB]) {
      for (const path of [
        `/artifacts/${aMdArtifactId}/versions/${aMdVersionId}/original`,
        `/artifacts/${aMdArtifactId}/versions/${aMdVersionId}/preview`,
        `/artifacts/${aHtmlArtifactId}/versions/${aHtmlVersionId}/original`,
        `/artifacts/${aHtmlArtifactId}/versions/${aHtmlVersionId}/preview`
      ]) {
        const res = await apiJson(path, {
          auth: token,
          accountHeader: accountA
        })
        expect(res.status).toBe(403)
        assertNoSecretsOrSandboxToken(await res.text())
      }
    }

    // Sandbox boundary checks: extract token from A's valid sandbox URL
    const tokenMatch = aHtmlSandboxUrl.match(/^\/task-sprite\/library\/preview-sandbox\/([^/]+)\/bundle\//)
    expect(tokenMatch).not.toBeNull()
    const validToken = tokenMatch![1]
    const tamperedToken = `${validToken.slice(0, -2)}${validToken.endsWith('aa') ? 'bb' : 'aa'}`

    // Tampered token rejected with 401 and no content leak
    const tamperedRes = await fetch(
      `${serverOrigin}/task-sprite/library/preview-sandbox/${tamperedToken}/bundle/index.html`
    )
    expect(tamperedRes.status).toBe(401)
    assertNoFileSecrets(await tamperedRes.text())

    // Encoded slash traversal (%2e%2e%2f) reaches controller and is rejected with 400
    const encodedSlashTraversalRes = await fetch(
      `${serverOrigin}/task-sprite/library/preview-sandbox/${validToken}/bundle/%2e%2e%2foriginal%2findex.html`
    )
    expect(encodedSlashTraversalRes.status).toBe(400)
    assertNoFileSecrets(await encodedSlashTraversalRes.text())

    // Double-encoded path traversal (%252e%252e) reaches controller and is rejected with 400
    const doubleEncodedTraversalRes = await fetch(
      `${serverOrigin}/task-sprite/library/preview-sandbox/${validToken}/bundle/%252e%252e/original/index.html`
    )
    expect(doubleEncodedTraversalRes.status).toBe(400)
    assertNoFileSecrets(await doubleEncodedTraversalRes.text())

    // Raw HTTP unnormalized literal ../ traversal (bypassing WHATWG URL normalization) hits controller and returns 400
    const parsedOrigin = new URL(serverOrigin)
    const rawHost = parsedOrigin.hostname.replace(/^\[|\]$/g, '')
    const rawTraversal = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          hostname: rawHost,
          port: Number(parsedOrigin.port),
          method: 'GET',
          path: `/task-sprite/library/preview-sandbox/${validToken}/bundle/../original/index.html`,
          headers: { Connection: 'close' },
          timeout: 3000
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => chunks.push(chunk))
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8')
            })
          )
        }
      )
      req.on('timeout', () => {
        req.destroy(new Error('Raw traversal HTTP request timed out'))
      })
      req.on('error', reject)
      req.end()
    })
    expect(rawTraversal.status).toBe(400)
    assertNoFileSecrets(rawTraversal.body)

    // Client-normalized fetch ../ traversal rejected at router level with 404 and no content leak
    const literalTraversalRes = await fetch(
      `${serverOrigin}/task-sprite/library/preview-sandbox/${validToken}/bundle/../original/index.html`
    )
    expect(literalTraversalRes.status).toBe(404)
    assertNoFileSecrets(await literalTraversalRes.text())

    // Requesting files outside this version's bundle (e.g. A's markdown file or B's CSS asset) rejected with 404
    const nonBundleFileA = await fetch(
      `${serverOrigin}/task-sprite/library/preview-sandbox/${validToken}/bundle/secret-a.md`
    )
    expect(nonBundleFileA.status).toBe(404)
    assertNoFileSecrets(await nonBundleFileA.text())

    const nonBundleFileB = await fetch(
      `${serverOrigin}/task-sprite/library/preview-sandbox/${validToken}/bundle/css/site.css`
    )
    expect(nonBundleFileB.status).toBe(404)
    const nonBundleBText = await nonBundleFileB.text()
    expect(nonBundleBText).not.toContain('color: #222')
  })
})
