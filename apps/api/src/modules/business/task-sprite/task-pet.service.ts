import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common'
import { Prisma, type PrismaClient } from '../../../generated/prisma/client.js'
import { PRISMA } from '../../../common/database/prisma.provider.js'
import { FilesService } from '../../files/files.service.js'
import { activePetId, dailyPetId, petOrder } from './task-pet-rotation.js'
import { compactPetImage } from './task-pet-image.js'
import type { SpritePetPoses } from '@template/contracts'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const jobLifetime = 3 * 60_000
const generationWindow = 24 * 60 * 60_000
const generationLimit = 5
const basePrompt = '将参考照片中的宠物画成复古游戏像素桌宠。保留花色、体型和标志性特征。居中，正面或略微侧身的全身坐姿，主体完整，清晰的大像素色块与轮廓，少量颜色。真实透明背景，仅一个角色，无文字、道具、边框、地板和阴影。'
const poses = {
  working: '向前微探，眼睛专注看着前面，身体保持稳定坐姿。',
  reminder: '突然注意到消息，抬头睁大眼睛；有耳朵的动物竖起耳朵。',
  celebrate: '开心庆祝，抬起一只前爪；如果是鸟则展开一侧翅膀。',
  rest: '闭眼安静地趴下或蜷起来打盹，四肢自然收起。'
} as const
type Pose = keyof typeof poses

function petName(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('Invalid pet name')
  const name = value.trim()
  if (!name || [...name].length > 24 || /\p{Cc}/u.test(name)) throw new BadRequestException('Invalid pet name')
  return name
}

@Injectable()
export class TaskPetService {
  fetcher: typeof fetch = fetch
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient, private readonly files: FilesService) {}

  private async generationQuota(db: Pick<PrismaClient, 'taskSpritePet'>, accountId: string, now = Date.now()) {
    const used = await db.taskSpritePet.count({ where: { accountId, createdAt: { gt: new Date(now - generationWindow) } } })
    return { remaining: Math.max(0, generationLimit - used), limit: generationLimit }
  }

  async current(accountId: string, ownerId: string) {
    const account = await this.prisma.taskSpriteAccount.findUniqueOrThrow({ where: { userId: accountId } })
    const library = await this.prisma.taskSpritePet.findMany({
      where: { accountId, status: 'applied', image: { not: null } },
      orderBy: [...petOrder], select: { id: true, image: true, poses: true, name: true }
    })
    const selectedId = dailyPetId(account, library.map(pet => pet.id))
    const selected = library.find(pet => pet.id === selectedId)
    const draft = await this.prisma.taskSpritePet.findFirst({
      where: { accountId, ownerId, createdAt: { gt: new Date(Date.now() - generationWindow) } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true, createdAt: true }
    })
    return { available: Boolean(process.env.ARK_API_KEY), id: selected?.id ?? null, image: selected?.image ?? null, name: selected?.name ?? null,
      poses: selected?.poses ?? null, quota: await this.generationQuota(this.prisma, accountId), rotation: account.petRotationAt ? 'daily' : 'fixed',
      library: library.map(pet => ({ id: pet.id, image: pet.image, name: pet.name, hasPoses: Boolean(pet.poses) })),
      pendingId: draft?.status === 'ready' || (draft?.status === 'pending' && draft.createdAt.getTime() > Date.now() - jobLifetime) ? draft.id : null }
  }

  async start(accountId: string, ownerId: string, input: unknown) {
    const key = process.env.ARK_API_KEY
    if (!key) throw new ServiceUnavailableException('Pet generation is unavailable')
    const { fileId, petId } = (input ?? {}) as { fileId?: unknown; petId?: unknown }
    if ((fileId === undefined) === (petId === undefined)) throw new BadRequestException('Select a photo or an existing pet')
    const id = petId ?? fileId
    if (typeof id !== 'string' || !uuid.test(id)) throw new BadRequestException('Invalid photo or pet')
    const photo = fileId === undefined ? null : await this.files.readUrl(ownerId, id)
    const { job, fresh, quota } = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT user_id FROM task_sprite_accounts WHERE user_id = ${accountId}::uuid FOR UPDATE`)
      const now = Date.now()
      const pending = await tx.taskSpritePet.findFirst({
        where: { accountId, createdAt: { gt: new Date(now - jobLifetime) }, status: 'pending' }
      })
      const quota = await this.generationQuota(tx, accountId, now)
      if (pending) {
        if (pending.ownerId !== ownerId) throw new ConflictException('This workspace already has a pet generating')
        return { job: pending, fresh: false, quota }
      }
      if (quota.remaining === 0) throw new ForbiddenException('Pet generation daily limit reached')
      const account = await tx.taskSpriteAccount.findUniqueOrThrow({ where: { userId: accountId } })
      let image: string | null = null
      if (petId !== undefined) {
        const selected = await tx.taskSpritePet.findFirst({ where: { id, accountId, status: 'applied' }, select: { image: true } })
        if (!selected?.image) throw new ConflictException('Saved pet changed')
        image = selected.image
      }
      await tx.taskSpritePet.deleteMany({
        where: { accountId, status: { not: 'applied' }, createdAt: { lt: new Date(now - 7 * 24 * 60 * 60_000) } }
      })
      return { job: await tx.taskSpritePet.create({ data: { accountId, ownerId, image, sourcePetId: petId === undefined ? null : id } }), fresh: true, quota: { ...quota, remaining: quota.remaining - 1 } }
    })
    if (fresh) void this.generate(job.id, photo?.url ?? null, job.image, key).catch(() => {})
    return { id: job.id, quota }
  }

  private async renderImage(image: string, prompt: string, key: string) {
    const result = await this.fetcher('https://ark.cn-beijing.volces.com/api/v3/images/generations', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(110_000),
      body: JSON.stringify({
        model: process.env.ARK_PET_MODEL || 'doubao-seedream-5-5-261028',
        image, prompt, size: '1536x1536', response_format: 'b64_json',
        output_format: 'png', background: 'transparent', watermark: false
      })
    })
    if (!result.ok) throw new Error('Seedream request failed')
    const output = (await result.json() as { data?: { b64_json?: string }[] }).data?.[0]?.b64_json
    if (!output || output.length > 22_000_000) throw new Error('Missing Seedream image')
    return compactPetImage(Buffer.from(output, 'base64')).toString('base64')
  }

  private async generate(id: string, photo: string | null, base: string | null, key: string) {
    let state: { status: string; image?: string; poses?: SpritePetPoses }
    try {
      if (photo) {
        state = { status: 'ready', image: await this.renderImage(photo, basePrompt, key) }
      } else {
        if (!base) throw new Error('Missing base pet')
        const reference = `data:image/png;base64,${base}`
        const keys = Object.keys(poses) as Pose[]
        const generated = await Promise.allSettled(keys.map(pose => this.renderImage(reference,
          `保留参考图里同一只像素桌宠。严格保留毛色、花纹、体型、脸、像素块大小、描边和配色，主体相同大小，脚底对齐画布下方，只改变动作：${poses[pose]} 全身完整，仅一个角色，真实透明背景，无文字、场景、道具、边框、阴影或特效。`, key)))
        const images: SpritePetPoses = {}
        generated.forEach((result, index) => {
          if (result.status === 'fulfilled' && result.value !== base) images[keys[index]] = result.value
        })
        if (!Object.keys(images).length) throw new Error('No usable pet poses')
        state = { status: 'ready', poses: images }
      }
    } catch {
      state = { status: 'failed' }
    }
    await this.prisma.taskSpritePet.updateMany({ where: { id, status: 'pending' }, data: state })
  }

  async job(accountId: string, ownerId: string, id: string) {
    if (!uuid.test(id)) throw new NotFoundException('Pet image not found')
    const job = await this.prisma.taskSpritePet.findFirst({ where: { id, accountId, ownerId } })
    if (!job) throw new NotFoundException('Pet image not found')
    if (job.status === 'archived') return { status: 'failed', image: null, poses: null }
    const expired = job.status === 'pending' && job.createdAt.getTime() <= Date.now() - jobLifetime
    return { status: expired ? 'failed' : job.status, image: job.image, poses: job.poses }
  }

  async select(accountId: string, ownerId: string, input: unknown) {
    const { id, saveOnly = false, name } = (input ?? {}) as { id?: unknown; saveOnly?: unknown; name?: unknown }
    const displayName = name === undefined ? undefined : petName(name)
    if ((id !== null && (typeof id !== 'string' || !uuid.test(id))) || typeof saveOnly !== 'boolean' || (!id && (saveOnly || displayName !== undefined))) {
      throw new BadRequestException('Invalid pet image')
    }
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT user_id FROM task_sprite_accounts WHERE user_id = ${accountId}::uuid FOR UPDATE`)
      const account = await tx.taskSpriteAccount.findUniqueOrThrow({ where: { userId: accountId } })
      let selected = account.petImageId
      let rotationAt = account.petRotationAt
      if (id) {
        const pet = await tx.taskSpritePet.findFirst({ where: { id, accountId, status: { in: ['ready', 'applied'] } } })
        if (!pet?.image || (pet.status === 'ready' && pet.ownerId !== ownerId)) throw new NotFoundException('Pet image not found')
        if (pet.status === 'ready') {
          const source = pet.sourcePetId
            ? await tx.taskSpritePet.findFirst({ where: { id: pet.sourcePetId, accountId, status: 'applied' } })
            : null
          if (pet.sourcePetId && !source) throw new ConflictException('Saved pet changed')
          const today = await activePetId(tx, accountId, account)
          const last = await tx.taskSpritePet.aggregate({ where: { accountId, status: 'applied' }, _max: { position: true } })
          await tx.taskSpritePet.update({
            where: { id }, data: { status: 'applied', name: source ? source.name : displayName ?? null,
              position: source?.position ?? ((last._max.position ?? 0) + 1) }
          })
          if (source) await tx.taskSpritePet.update({ where: { id: source.id }, data: { status: 'archived' } })
          if (rotationAt) {
            selected = today === source?.id ? id : today
            rotationAt = new Date()
          } else if (source?.id === selected) {
            selected = id
          }
        }
      }
      if (!saveOnly) { selected = id; rotationAt = null }
      if (selected !== account.petImageId || rotationAt !== account.petRotationAt) {
        await tx.taskSpriteAccount.update({
          where: { userId: accountId }, data: { petImageId: selected, petRotationAt: rotationAt, revision: { increment: 1 } }
        })
        await tx.$queryRaw(Prisma.sql`SELECT pg_notify('task_sprite_changes', ${accountId})::text`)
      }
    })
    return this.current(accountId, ownerId)
  }

  async rename(accountId: string, ownerId: string, id: string, input: unknown) {
    if (!uuid.test(id)) throw new NotFoundException('Pet image not found')
    const name = petName((input as { name?: unknown } | null)?.name)
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT user_id FROM task_sprite_accounts WHERE user_id = ${accountId}::uuid FOR UPDATE`)
      const changed = await tx.taskSpritePet.updateMany({
        where: { id, accountId, status: 'applied' }, data: { name }
      })
      if (!changed.count) throw new NotFoundException('Pet image not found')
    })
    return this.current(accountId, ownerId)
  }

  async remove(accountId: string, ownerId: string, id: string, draft: boolean) {
    if (!uuid.test(id)) throw new NotFoundException('Pet image not found')
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT user_id FROM task_sprite_accounts WHERE user_id = ${accountId}::uuid FOR UPDATE`)
      const pet = await tx.taskSpritePet.findFirst({
        where: draft
          ? { id, accountId, ownerId, status: { in: ['ready', 'archived'] } }
          : { id, accountId, status: { in: ['applied', 'archived'] } },
        select: { status: true }
      })
      if (!pet) throw new NotFoundException('Pet image not found')
      if (pet.status === 'archived') return

      const account = await tx.taskSpriteAccount.findUniqueOrThrow({ where: { userId: accountId } })
      let selected = account.petImageId
      let rotationAt = account.petRotationAt
      if (pet.status === 'applied') {
        if (rotationAt) {
          const library = await tx.taskSpritePet.findMany({
            where: { accountId, status: 'applied', image: { not: null } }, orderBy: [...petOrder], select: { id: true }
          })
          const ids = library.map(item => item.id)
          const today = dailyPetId(account, ids)
          const next = ids[(ids.indexOf(id) + 1) % ids.length]
          selected = today === id ? (ids.length > 1 ? next : null) : today
          rotationAt = ids.length > 2 ? new Date() : null
        } else if (selected === id) {
          selected = null
        }
      }
      // Retain the attempt timestamp so discarding does not reset the rolling quota.
      await tx.taskSpritePet.updateMany({
        where: { accountId, OR: [{ id }, { sourcePetId: id, status: { in: ['pending', 'ready'] } }] },
        data: { status: 'archived', image: null, poses: Prisma.DbNull, name: null }
      })
      if (selected !== account.petImageId || rotationAt !== account.petRotationAt) {
        await tx.taskSpriteAccount.update({
          where: { userId: accountId }, data: { petImageId: selected, petRotationAt: rotationAt, revision: { increment: 1 } }
        })
        await tx.$queryRaw(Prisma.sql`SELECT pg_notify('task_sprite_changes', ${accountId})::text`)
      }
    })
    return this.current(accountId, ownerId)
  }

  async rotate(accountId: string, ownerId: string) {
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT user_id FROM task_sprite_accounts WHERE user_id = ${accountId}::uuid FOR UPDATE`)
      const account = await tx.taskSpriteAccount.findUniqueOrThrow({ where: { userId: accountId } })
      if (account.petRotationAt) return
      const library = await tx.taskSpritePet.findMany({
        where: { accountId, status: 'applied' }, orderBy: [...petOrder], select: { id: true }
      })
      if (library.length < 2) throw new BadRequestException('Save at least two pets')
      await tx.taskSpriteAccount.update({
        where: { userId: accountId },
        data: { petImageId: account.petImageId ?? library[0].id, petRotationAt: new Date(), revision: { increment: 1 } }
      })
      await tx.$queryRaw(Prisma.sql`SELECT pg_notify('task_sprite_changes', ${accountId})::text`)
    })
    return this.current(accountId, ownerId)
  }
}
