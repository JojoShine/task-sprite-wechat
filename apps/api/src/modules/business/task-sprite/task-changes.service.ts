import { BadRequestException, Inject, Injectable, OnModuleDestroy } from '@nestjs/common'
import { Client } from 'pg'
import type { PrismaClient } from '../../../generated/prisma/client.js'
import { PRISMA } from '../../../common/database/prisma.provider.js'
import { loadConfig } from '../../../common/config/app-config.js'
@Injectable()
export class TaskChangesService implements OnModuleDestroy {
  private client?: Client
  private connecting?: Promise<void>
  private stopped = false
  private readonly waiters = new Map<string, Set<() => void>>()
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}
  private wake(userId?: string) {
    for (const [id, callbacks] of this.waiters) if (!userId || userId === id) for (const callback of callbacks) callback()
  }
  private listen() {
    if (this.stopped) return Promise.reject(new Error('Notification service stopped'))
    if (this.connecting) return this.connecting
    if (this.client) return Promise.resolve()
    const client = new Client({connectionString:loadConfig(process.env).databaseUrl, connectionTimeoutMillis:3000, query_timeout:3000})
    const failed = () => {
      if (this.client === client) this.client = undefined
      this.wake()
      void client.end().catch(() => {})
    }
    client.on('error', failed)
    client.on('end', () => { if (this.client === client) { this.client = undefined; this.wake() } })
    client.on('notification', message => { if (message.channel === 'task_sprite_changes') this.wake(message.payload) })
    this.connecting = (async () => {
      try {
        await client.connect()
        await client.query('LISTEN task_sprite_changes')
        if (this.stopped) { await client.end(); return }
        this.client = client
      } catch (error) { await client.end().catch(() => {}); throw error }
      finally { this.connecting = undefined }
    })()
    return this.connecting
  }
  async onModuleDestroy() {
    this.stopped = true
    this.wake()
    await this.connecting?.catch(() => {})
    await this.client?.end().catch(() => {})
    this.client = undefined
  }
  async wait(userId: string, value: unknown, signal: AbortSignal) {
    const cursor = (value as {cursor?: unknown} | null)?.cursor
    if (!Number.isSafeInteger(cursor) || (cursor as number) < 0) throw new BadRequestException('Invalid cursor')
    let wake!: () => void
    const awakened = new Promise<void>(resolve => { wake = resolve })
    const callbacks = this.waiters.get(userId) ?? new Set<() => void>()
    callbacks.add(wake)
    this.waiters.set(userId, callbacks)
    signal.addEventListener('abort', wake, {once:true})
    const timer = setTimeout(wake, 20000)
    const revision = async () => (await this.prisma.taskSpriteAccount.findUnique({where:{userId},select:{revision:true}}))?.revision ?? 0
    try {
      // Register before subscribing, subscribe before snapshot; a wake remains latched.
      await this.listen()
      const before = await revision()
      if (before <= (cursor as number) && !signal.aborted && !this.stopped) await awakened
      const current = await revision()
      return {revision:current, changed:current > (cursor as number)}
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', wake)
      callbacks.delete(wake)
      if (!callbacks.size) this.waiters.delete(userId)
    }
  }
}
