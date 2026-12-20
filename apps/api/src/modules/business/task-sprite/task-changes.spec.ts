import { EventEmitter } from 'node:events'
import { vi } from 'vitest'
const state = vi.hoisted(() => ({clients: [] as any[]}))
vi.mock('pg', () => ({Client: class extends EventEmitter {
  constructor() { super(); state.clients.push(this) }
  connect = vi.fn(async () => {})
  query = vi.fn(async () => {})
  end = vi.fn(async () => {this.emit('end')})
}}))
vi.mock('../../../common/config/app-config.js', () => ({loadConfig: () => ({databaseUrl:'unused'})}))
import { TaskChangesService } from './task-changes.service.js'
describe('workspace change wait', () => {
  let revision: number, service: TaskChangesService
  beforeEach(() => {vi.useFakeTimers(); state.clients.length = 0; revision = 0; service = new TaskChangesService({taskSpriteAccount:{findUnique:vi.fn(async () => ({revision}))}} as any)})
  afterEach(async () => {await service.onModuleDestroy(); vi.useRealTimers()})
  const tick = async () => {for(let i=0;i<15;i++) await Promise.resolve()}
  it('rejects invalid cursors before opening connections',async () => {
    for(const cursor of [-1, 1.2, '0', Number.MAX_SAFE_INTEGER+1, undefined]) await expect(service.wait('a',{cursor},new AbortController().signal)).rejects.toThrow('Invalid cursor')
    expect(state.clients).toHaveLength(0)
  })
  it('shares one listener and wakes only the changed workspace',async () => {
    let otherDone=false
    const a=service.wait('a',{cursor:0},new AbortController().signal), b=service.wait('a',{cursor:0},new AbortController().signal)
    const cancel=new AbortController(), other=service.wait('b',{cursor:0},cancel.signal).then(value=>{otherDone=true;return value})
    await tick(); expect(state.clients).toHaveLength(1)
    revision=1;state.clients[0].emit('notification',{channel:'task_sprite_changes',payload:'a'})
    expect(await a).toEqual({revision:1,changed:true});expect(await b).toEqual({revision:1,changed:true});expect(otherDone).toBe(false)
    cancel.abort();await other;expect((service as any).waiters.size).toBe(0)
  })
  it('returns unchanged heartbeat and removes waiter',async () => {
    const wait=service.wait('a',{cursor:0},new AbortController().signal)
    await tick();await vi.advanceTimersByTimeAsync(20000)
    expect(await wait).toEqual({revision:0,changed:false});expect((service as any).waiters.size).toBe(0)
  })
  it('detects commit before snapshot and reconnects after connection loss',async () => {
    revision=1;expect(await service.wait('a',{cursor:0},new AbortController().signal)).toEqual({revision:1,changed:true})
    const pending=service.wait('a',{cursor:1},new AbortController().signal);await tick()
    state.clients[0].emit('error',new Error('lost'));expect(await pending).toEqual({revision:1,changed:false})
    const abort=new AbortController(), next=service.wait('a',{cursor:1},abort.signal);await tick();expect(state.clients).toHaveLength(2);abort.abort();await next
  })
  it('cancels already aborted requests and releases waiters on shutdown',async () => {
    const abort=new AbortController();abort.abort()
    expect(await service.wait('a',{cursor:0},abort.signal)).toEqual({revision:0,changed:false})
    const pending=service.wait('a',{cursor:0},new AbortController().signal);await tick()
    await service.onModuleDestroy();expect(await pending).toEqual({revision:0,changed:false})
    expect((service as any).waiters.size).toBe(0)
  })
  it('latches notifications between subscription and snapshot',async () => {
    const pending=service.wait('a',{cursor:0},new AbortController().signal)
    state.clients[0].emit('notification',{channel:'task_sprite_changes',payload:'a'});await tick()
    expect(await pending).toEqual({revision:0,changed:false})
  })
})
