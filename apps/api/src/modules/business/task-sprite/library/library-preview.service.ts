import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common'
import type { PrismaClient } from '../../../../generated/prisma/client.js'
import { Prisma } from '../../../../generated/prisma/client.js'
import { PRISMA } from '../../../../common/database/prisma.provider.js'
import { LibraryStorageConfigService } from './library-storage-config.service.js'
import { LibraryStorageService, type LibraryStorageDriver } from './library-storage.service.js'
import { parseXlsxWorkbook } from './library-xlsx.js'
import { signPreviewToken } from './library-types.js'

const execFileAsync = promisify(execFile)

export const TASK_SPRITE_OFFICE_CONVERTER = Symbol('TASK_SPRITE_OFFICE_CONVERTER')

export interface OfficePdfConverter {
  convertToPdf(input: { buffer: Buffer; fileName: string; kind: 'docx' | 'pptx' }): Promise<Buffer>
  isAvailable(): Promise<boolean>
  describe(): string
}

const CANDIDATE_SOFFICE_PATHS = [
  '/Applications/LibreOffice.app/Contents/MacOS/soffice',
  '/opt/homebrew/bin/soffice',
  '/usr/local/bin/soffice',
  '/usr/bin/soffice',
  '/usr/bin/libreoffice'
]

export async function detectSofficeBinary(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const configured = env.TASK_SPRITE_SOFFICE_BIN?.trim()
  if (configured) {
    try {
      await access(configured, fsConstants.X_OK)
      return configured
    } catch {
      return null
    }
  }
  for (const candidate of CANDIDATE_SOFFICE_PATHS) {
    try {
      await access(candidate, fsConstants.X_OK)
      return candidate
    } catch {
      // continue
    }
  }
  for (const name of ['soffice', 'libreoffice']) {
    try {
      const { stdout } = await execFileAsync('which', [name], { timeout: 3000 })
      const resolved = stdout.trim()
      if (resolved) return resolved
    } catch {
      // continue
    }
  }
  return null
}

export class LibreOfficePdfConverter implements OfficePdfConverter {
  private readonly timeoutMs: number

  constructor(timeoutMs = 60_000) {
    this.timeoutMs = timeoutMs
  }

  async isAvailable(): Promise<boolean> {
    return (await detectSofficeBinary()) !== null
  }

  describe(): string {
    return 'LibreOffice headless PDF converter (soffice)'
  }

  async convertToPdf(input: { buffer: Buffer; fileName: string; kind: 'docx' | 'pptx' }): Promise<Buffer> {
    const bin = await detectSofficeBinary()
    if (!bin) {
      throw new Error('LibreOffice (soffice) is not installed on this server; original file remains downloadable')
    }

    const workDir = await mkdtemp(join(tmpdir(), 'ts-lib-office-'))
    const profileDir = join(workDir, 'profile')
    const outDir = join(workDir, 'out')
    const ext = input.kind === 'pptx' ? '.pptx' : '.docx'
    const inFile = join(workDir, `source${ext}`)
    const outFile = join(outDir, 'source.pdf')

    try {
      await mkdir(outDir, { recursive: true })
      await mkdir(profileDir, { recursive: true })
      await writeFile(inFile, input.buffer)
      await execFileAsync(
        bin,
        [
          '--headless',
          '--nologo',
          '--nodefault',
          '--nofirststartwizard',
          `-env:UserInstallation=file://${profileDir}`,
          '--convert-to',
          'pdf',
          '--outdir',
          outDir,
          inFile
        ],
        { timeout: this.timeoutMs }
      )
      const pdf = await readFile(outFile)
      if (pdf.length < 5 || !pdf.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
        throw new Error('Office conversion did not produce a valid PDF document')
      }
      return pdf
    } finally {
      await rm(workDir, { recursive: true, force: true })
    }
  }
}

function sanitizeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/[\r\n]+/g, ' ').trim().slice(0, 500) || 'Preview generation failed'
}

@Injectable()
export class LibraryPreviewService implements OnModuleDestroy {
  private readonly converter: OfficePdfConverter
  private readonly activeJobs = new Map<string, Promise<void>>()

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly storage: LibraryStorageService,
    @Optional() @Inject(TASK_SPRITE_OFFICE_CONVERTER) converter?: OfficePdfConverter,
    @Optional() private readonly storageConfig?: LibraryStorageConfigService
  ) {
    this.converter = converter ?? new LibreOfficePdfConverter()
  }

  private async resolveDriver(accountId: string, storageProvider?: string | null): Promise<LibraryStorageDriver> {
    if (this.storageConfig) {
      return this.storageConfig.resolveStorageForVersion(accountId, storageProvider)
    }
    return this.storage
  }

  async onModuleDestroy(): Promise<void> {
    await this.waitForAllPreviews()
  }

  async waitForPreview(versionId: string): Promise<void> {
    const job = this.activeJobs.get(versionId)
    if (job) await job
  }

  async waitForAllPreviews(): Promise<void> {
    if (this.activeJobs.size === 0) return
    await Promise.allSettled(Array.from(this.activeJobs.values()))
  }

  issueWorkspaceSandboxUrl(input: { versionId: string; accountId: string; entryPath: string }): {
    previewUrl: string
    expiresAt: string
  } {
    const { token, expiresAt } = signPreviewToken({
      versionId: input.versionId,
      accountId: input.accountId
    })
    const encodedEntry = input.entryPath.split('/').map(encodeURIComponent).join('/')
    return {
      previewUrl: `/task-sprite/library/preview-sandbox/${token}/bundle/${encodedEntry}`,
      expiresAt
    }
  }

  /**
   * Generates or schedules preview for a finalized version.
   * - Synchronous for fast formats (xlsx, pdf, image, markdown, html, other)
   * - Asynchronous background job (pending -> processing -> ready | failed) for docx/pptx
   */
  async preparePreviewForVersion(versionId: string): Promise<void> {
    const version = await this.prisma.taskSpriteLibraryVersion.findUnique({ where: { id: versionId } })
    if (!version || version.uploadStatus !== 'ready') return

    if (version.kind === 'pdf' || version.kind === 'image' || version.kind === 'markdown') {
      await this.prisma.taskSpriteLibraryVersion.update({
        where: { id: versionId },
        data: {
          previewStatus: 'ready',
          previewStorageKey: null,
          previewMimeType: version.mimeType,
          previewError: null
        }
      })
      return
    }

    if (version.kind === 'html') {
      if (!version.htmlBundlePrefix || !version.htmlEntryPath) {
        await this.prisma.taskSpriteLibraryVersion.update({
          where: { id: versionId },
          data: {
            previewStatus: 'failed',
            previewError: 'HTML bundle entry file is missing'
          }
        })
        return
      }
      await this.prisma.taskSpriteLibraryVersion.update({
        where: { id: versionId },
        data: {
          previewStatus: 'ready',
          previewStorageKey: null,
          previewMimeType: 'text/html; charset=utf-8',
          previewError: null
        }
      })
      return
    }

    if (version.kind === 'xlsx') {
      await this.generateExcelPreview(version)
      return
    }

    if (version.kind === 'docx' || version.kind === 'pptx') {
      await this.prisma.taskSpriteLibraryVersion.update({
        where: { id: versionId },
        data: {
          previewStatus: 'pending',
          previewError: null
        }
      })
      this.enqueueOfficeConversion(versionId)
      return
    }

    await this.prisma.taskSpriteLibraryVersion.update({
      where: { id: versionId },
      data: {
        previewStatus: 'none',
        previewStorageKey: null,
        previewMimeType: null,
        previewError: null
      }
    })
  }

  private async generateExcelPreview(version: {
    id: string
    accountId: string
    artifactId: string
    versionNumber: number
    storageKey: string
    storageProvider?: string | null
  }): Promise<void> {
    await this.prisma.taskSpriteLibraryVersion.update({
      where: { id: version.id },
      data: { previewStatus: 'processing', previewError: null }
    })

    try {
      const driver = await this.resolveDriver(version.accountId, version.storageProvider)
      const obj = await driver.getObject(version.storageKey)
      if (!obj) throw new Error('Original spreadsheet object not found in storage')
      const workbook = parseXlsxWorkbook(obj.buffer)
      const jsonBytes = Buffer.from(JSON.stringify(workbook), 'utf8')
      const previewStorageKey = `${version.accountId}/artifacts/${version.artifactId}/v${version.versionNumber}/preview/workbook.json`
      await driver.putObject(previewStorageKey, jsonBytes, 'application/json; charset=utf-8')
      const meta = {
        sheetCount: workbook.sheetCount,
        sheetNames: workbook.sheets.map((s) => s.name),
        totalRows: workbook.sheets.reduce((sum, s) => sum + s.rowCount, 0)
      }
      await this.prisma.taskSpriteLibraryVersion.update({
        where: { id: version.id },
        data: {
          previewStatus: 'ready',
          previewStorageKey,
          previewMimeType: 'application/json; charset=utf-8',
          previewMeta: meta as Prisma.InputJsonValue,
          previewError: null
        }
      })
    } catch (error) {
      await this.prisma.taskSpriteLibraryVersion.update({
        where: { id: version.id },
        data: {
          previewStatus: 'failed',
          previewError: sanitizeErrorMessage(error)
        }
      })
    }
  }

  private enqueueOfficeConversion(versionId: string): void {
    if (this.activeJobs.has(versionId)) return
    const task = this.runOfficeConversion(versionId).finally(() => {
      this.activeJobs.delete(versionId)
    })
    this.activeJobs.set(versionId, task)
  }

  private async runOfficeConversion(versionId: string): Promise<void> {
    const version = await this.prisma.taskSpriteLibraryVersion.findUnique({ where: { id: versionId } })
    if (!version || version.uploadStatus !== 'ready') return
    if (version.kind !== 'docx' && version.kind !== 'pptx') return

    await this.prisma.taskSpriteLibraryVersion.update({
      where: { id: versionId },
      data: { previewStatus: 'processing', previewError: null }
    })

    try {
      const driver = await this.resolveDriver(version.accountId, version.storageProvider)
      const obj = await driver.getObject(version.storageKey)
      if (!obj) throw new Error('Original document object not found in storage')
      const pdfBuffer = await this.converter.convertToPdf({
        buffer: obj.buffer,
        fileName: version.fileName,
        kind: version.kind
      })
      if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length < 5 || !pdfBuffer.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
        throw new Error('Converted preview is not a valid PDF')
      }
      const previewStorageKey = `${version.accountId}/artifacts/${version.artifactId}/v${version.versionNumber}/preview/document.pdf`
      await driver.putObject(previewStorageKey, pdfBuffer, 'application/pdf')
      await this.prisma.taskSpriteLibraryVersion.update({
        where: { id: versionId },
        data: {
          previewStatus: 'ready',
          previewStorageKey,
          previewMimeType: 'application/pdf',
          previewMeta: { pdfSizeBytes: pdfBuffer.length } as Prisma.InputJsonValue,
          previewError: null
        }
      })
    } catch (error) {
      try {
        await this.prisma.taskSpriteLibraryVersion.update({
          where: { id: versionId },
          data: {
            previewStatus: 'failed',
            previewError: sanitizeErrorMessage(error)
          }
        })
      } catch {
        // Ignore if test cleaned up the record during shutdown
      }
    }
  }
}
