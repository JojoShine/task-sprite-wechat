import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
jest.mock('@tarojs/taro', () => ({ __esModule: true, default: { getStorageSync: jest.fn(), setStorageSync: jest.fn(), removeStorageSync: jest.fn() } }))
jest.mock('../../../core/api/client', () => ({ apiRequest: jest.fn(), prepareSession: jest.fn(), ensureWechatSession: jest.fn(), logout: jest.fn() }))
jest.mock('../../../core/session/storage', () => ({ sessionStorage: { read: jest.fn(), write: jest.fn() } }))
import Taro from '@tarojs/taro'
import { apiRequest, prepareSession, ensureWechatSession, logout } from '../../../core/api/client'
import { sessionStorage } from '../../../core/session/storage'
import { connect, disconnectLocal, claimLicense, saveTask, getTask, synchronize, signOut, useSprite } from './runtime'
import type { SpriteTask } from '@template/contracts'
const license = (accountId: string) => ({ accountId, codeHint: 'TS-••••-ABCD', expiresAt: '2099-01-01T00:00:00.000Z', deviceLimit: 3, devicesUsed: 0 })
const task: SpriteTask = { id:'task-a',title:'Private task',description:'',priority:'med',category:null,dueDate:null,dueTime:null,status:'todo',inProgress:false,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',startedAt:null,completedAt:null }
const response = { cursor:0,results:[],changes:[],hasMore:false }
let storage: Record<string, unknown>
beforeEach(() => {
  disconnectLocal(); jest.resetAllMocks(); storage = {}
  jest.mocked(Taro.getStorageSync).mockImplementation((key: string) => storage[key])
  jest.mocked(Taro.setStorageSync).mockImplementation((key: string, value: unknown) => { storage[key] = value })
  jest.mocked(sessionStorage.read).mockResolvedValue({ accessToken:'token-a', cacheIdentity:'session-a' })
  jest.mocked(prepareSession).mockImplementation(() => sessionStorage.read())
  jest.mocked(ensureWechatSession).mockImplementation(() => apiRequest({url:'/users/me'}))
})
function api(user: string, account: string | null) {
  jest.mocked(apiRequest).mockImplementation(async ({url}) => {
    if (url === '/users/me') return {id:user} as any
    if (url.endsWith('/licenses/current')) return (account ? license(account) : null) as any
    return response as any
  })
}
test('an authenticated user without a license never syncs or writes task cache', async () => {
  api('user-a', null)
  await connect(); await synchronize()
  expect(apiRequest).toHaveBeenCalledWith({url:'/task-sprite/licenses/current'})
  expect(jest.mocked(apiRequest).mock.calls.some(([request]) => request.url.endsWith('/sync'))).toBe(false)
  expect(() => saveTask(task)).toThrow('LICENSE_REQUIRED')
  expect(jest.mocked(Taro.getStorageSync).mock.calls.some(([key]) => key.startsWith('task-sprite.tasks.'))).toBe(false)
})
test('a profile response from before logout cannot restore or upload the old account cache', async () => {
  let finish!: (value: unknown) => void
  jest.mocked(apiRequest).mockImplementationOnce(() => new Promise(resolve => { finish=resolve }))
  const pending=connect(); await Promise.resolve(); disconnectLocal(); finish({id:'user-a'}); await pending
  expect(jest.mocked(apiRequest).mock.calls.filter(([options]) => options.url.endsWith('/sync'))).toHaveLength(0)
})
test('workspace and authenticated user jointly isolate pending caches', async () => {
  api('user-a', 'workspace-a'); await connect(); saveTask(task); await synchronize()
  expect(storage['task-sprite.tasks.v2.user-a.workspace-a']).toBeDefined()
  disconnectLocal(); jest.mocked(sessionStorage.read).mockResolvedValue({accessToken:'token-b',cacheIdentity:'session-b'})
  api('user-b', 'workspace-a'); await connect()
  expect(getTask(task.id)).toBeUndefined()
  expect(storage['task-sprite.tasks.v2.user-a.workspace-a']).toBeDefined()
  expect(jest.mocked(apiRequest).mock.calls.filter(([request]) => request.url.endsWith('/sync')).at(-1)?.[0]).toEqual(expect.objectContaining({header:{'X-Task-Sprite-Account':'workspace-a'},data:expect.objectContaining({mutations:[]})}))
})
test('claim normalizes the single code, switches workspace, and fences an old sync response', async () => {
  api('user-a', 'workspace-a'); await connect()
  let finish!: (value: unknown) => void
  jest.mocked(apiRequest).mockImplementationOnce(() => new Promise(resolve => { finish=resolve }))
  saveTask(task)
  jest.mocked(apiRequest).mockResolvedValueOnce(license('workspace-b') as any).mockResolvedValueOnce(response as any)
  await claimLicense(' ts abcd-abcd abcd-abcd-abcd-abcd ')
  expect(apiRequest).toHaveBeenCalledWith({url:'/task-sprite/licenses/claim',method:'POST',data:{code:'TS-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD'}})
  finish({...response,changes:[{taskId:task.id,task,revision:1,deleted:false}]}); await Promise.resolve(); await Promise.resolve()
  expect(getTask(task.id)).toBeUndefined()
  expect((storage['task-sprite.tasks.v2.user-a.workspace-a'] as any).pending[task.id]).toBeDefined()
})
test('expired license metadata does not start cloud synchronization', async () => {
  jest.mocked(apiRequest).mockResolvedValueOnce({id:'user-a'} as any).mockResolvedValueOnce({...license('workspace-a'),expiresAt:'2020-01-01T00:00:00Z'} as any)
  await connect(); await synchronize()
  expect(jest.mocked(apiRequest).mock.calls.some(([request]) => request.url.endsWith('/sync'))).toBe(false)
})

test('a late license response cannot reveal another authenticated user workspace', async () => {
  let finish!: (value: unknown) => void
  jest.mocked(apiRequest).mockResolvedValueOnce({id:'user-a'} as any).mockImplementationOnce(() => new Promise(resolve => { finish=resolve }))
  const old = connect(); await tick()
  disconnectLocal(); jest.mocked(sessionStorage.read).mockResolvedValue({accessToken:'token-b',cacheIdentity:'session-b'})
  api('user-b', null); await connect()
  finish(license('workspace-a')); await old
  expect(jest.mocked(Taro.getStorageSync).mock.calls.some(([key]) => key.startsWith('task-sprite.tasks.'))).toBe(false)
  expect(() => saveTask(task)).toThrow('LICENSE_REQUIRED')
})
test('revoked cloud permission stops repeated uploads until authorization is checked again', async () => {
  api('user-a', 'workspace-a'); await connect()
  jest.mocked(apiRequest).mockRejectedValueOnce(new Error('HTTP_403'))
  saveTask(task); await synchronize()
  const count = jest.mocked(apiRequest).mock.calls.length
  await synchronize()
  expect(apiRequest).toHaveBeenCalledTimes(count)
  expect(() => saveTask(task)).toThrow('LICENSE_REQUIRED')
})

function coldStart(identity = 'session-a') {
  let runtime!: typeof import('./runtime')
  let request!: jest.Mock
  jest.isolateModules(() => {
    const taro = require('@tarojs/taro').default
    taro.getStorageSync.mockImplementation((key: string) => storage[key])
    taro.setStorageSync.mockImplementation((key: string, value: unknown) => { storage[key] = value })
    const sessions = require('../../../core/session/storage').sessionStorage
    sessions.read.mockResolvedValue({accessToken:'cold-token',cacheIdentity:identity})
    require('../../../core/api/client').prepareSession.mockImplementation(() => sessions.read())
    request = require('../../../core/api/client').apiRequest
    request.mockReset(); request.mockRejectedValue(new Error('network unavailable'))
    require('../../../core/api/client').ensureWechatSession.mockImplementation(() => request({url:'/users/me'}))
    runtime = require('./runtime')
  })
  return {runtime,request}
}
test('an offline fresh process restores its session workspace and saves edits without cloud requests', async () => {
  api('user-a','workspace-a'); await connect(); saveTask(task); await synchronize()
  const {runtime,request} = coldStart()
  await runtime.connect()
  expect(runtime.getTask(task.id)).toEqual(task)
  runtime.saveTask({...task,title:'Edited offline'})
  expect(runtime.getTask(task.id)?.title).toBe('Edited offline')
  expect((storage['task-sprite.tasks.v2.user-a.workspace-a'] as any).pending[task.id].task.title).toBe('Edited offline')
  expect(request.mock.calls.some(([value]) => value.url.endsWith('/sync'))).toBe(false)
})
test('an offline fresh process with another persisted session never exposes the previous cache', async () => {
  api('user-a','workspace-a'); await connect(); saveTask(task); await synchronize()
  const {runtime,request} = coldStart('different-login')
  await runtime.connect()
  expect(runtime.getTask(task.id)).toBeUndefined()
  expect(() => runtime.saveTask(task)).toThrow('LICENSE_REQUIRED')
  expect(request.mock.calls.some(([value]) => value.url.endsWith('/sync'))).toBe(false)
})
test('offline cached expiry prevents uploading and reconnect verifies licensing before pending edits sync', async () => {
  api('user-a','workspace-a'); await connect(); saveTask(task); await synchronize()
  const {runtime,request} = coldStart()
  await runtime.connect()
  request.mockImplementation(async ({url}) => url === '/users/me' ? {id:'user-a'} : url.endsWith('/licenses/current') ? {...license('workspace-a'),expiresAt:'2020-01-01'} : response)
  await runtime.connect(); await runtime.synchronize()
  expect(request.mock.calls.some(([value]) => value.url.endsWith('/sync'))).toBe(false)
  expect(runtime.getTask(task.id)).toEqual(task)
})

test('restored pending edits upload only after the same user and live workspace are verified', async () => {
  api('user-a','workspace-a'); await connect(); saveTask(task); await synchronize()
  const {runtime,request} = coldStart(); await runtime.connect()
  runtime.saveTask({...task,title:'Offline pending'})
  request.mockClear()
  request.mockImplementation(async ({url,data}) => url === '/users/me' ? {id:'user-a'} : url.endsWith('/licenses/current') ? license('workspace-a') : {...response,results:data.mutations.map((mutation: any) => ({status:'accepted',taskId:mutation.taskId,mutationId:mutation.mutationId,revision:1}))})
  await runtime.connect()
  expect(request.mock.calls.map(([value]) => value.url)).toEqual(['/users/me','/task-sprite/licenses/current','/task-sprite/sync'])
  expect(request.mock.calls[2][0].data.mutations[0].task.title).toBe('Offline pending')
})

test('a cached license that expired before cold launch cannot upload', async () => {
  api('user-a','workspace-a'); await connect(); saveTask(task); await synchronize()
  const pointer = storage['task-sprite.current-workspace.v1'] as any
  pointer.license = {...pointer.license,expiresAt:'2020-01-01'}
  const {runtime,request} = coldStart(); await runtime.connect(); await runtime.synchronize()
  expect(runtime.getTask(task.id)).toEqual(task)
  expect(request.mock.calls.some(([value]) => value.url.endsWith('/sync'))).toBe(false)
})
test('an existing token session receives a local cache identity before live ownership verification', async () => {
  const stored = {accessToken:'legacy-token',refreshToken:'legacy-refresh',cacheIdentity:'upgraded-session'}
  jest.mocked(prepareSession).mockImplementation(async () => { await sessionStorage.write(stored); return stored })
  jest.mocked(sessionStorage.read).mockResolvedValue(stored)
  api('user-a','workspace-a'); await connect()
  expect(sessionStorage.write).toHaveBeenCalledWith(expect.objectContaining({cacheIdentity:expect.any(String)}))
  const pointer = storage['task-sprite.current-workspace.v1'] as any
  expect(pointer).toEqual(expect.objectContaining({userId:'user-a',cacheIdentity:expect.any(String),license:license('workspace-a')}))
  expect(JSON.stringify(pointer)).not.toContain('legacy-token')
  expect(JSON.stringify(pointer)).not.toContain('legacy-refresh')
})

test('a legacy session upgrades once and completes connect when profile authentication refreshes its token', async () => {
  const {createSessionClient} = jest.requireActual<typeof import('../../../core/session/auth')>('../../../core/session/auth')
  let stored = {accessToken:'expired',refreshToken:'legacy-refresh'} as import('../../../core/session/auth').StoredSession
  jest.mocked(sessionStorage.read).mockImplementation(async () => ({...stored}))
  jest.mocked(sessionStorage.write).mockImplementation(async value => {stored={...value}})
  const request = jest.fn(async (options: any): Promise<any> => {
    if (options.url === '/auth/refresh') return {statusCode:200,data:{accessToken:'renewed',refreshToken:'next-refresh'}}
    if (options.header?.Authorization === 'Bearer expired') return {statusCode:401,data:{}}
    return {statusCode:200,data:options.url === '/users/me' ? {id:'user-a'} : options.url.endsWith('/licenses/current') ? license('workspace-a') : response}
  })
  const api = createSessionClient({storage:sessionStorage,getCode:async () => '',request})
  jest.mocked(prepareSession).mockImplementation(() => api.prepareSession())
  jest.mocked(apiRequest).mockImplementation(options => api.apiRequest(options))
  await connect()
  expect(stored.accessToken).toBe('renewed')
  expect(stored.cacheIdentity).toEqual(expect.any(String))
  expect(request.mock.calls.filter(([options]) => options.url === '/auth/refresh')).toHaveLength(1)
  expect(request.mock.calls.some(([options]) => options.url.endsWith('/sync'))).toBe(true)
  expect(storage['task-sprite.current-workspace.v1']).toEqual(expect.objectContaining({userId:'user-a',cacheIdentity:stored.cacheIdentity,license:license('workspace-a')}))
})

test('explicit logout hides the current account immediately even if server revocation fails', async () => {
  api('user-a','workspace-a'); await connect(); saveTask(task); await synchronize()
  let fail!: (error: Error) => void
  jest.mocked(logout).mockImplementationOnce(() => new Promise((_, reject) => {fail=reject}))
  const pending=signOut()
  expect(getTask(task.id)).toBeUndefined()
  expect(storage['task-sprite.tasks.v2.user-a.workspace-a']).toBeDefined()
  fail(new Error('network unavailable')); await pending
  expect(getTask(task.id)).toBeUndefined()
})


test('cached user and license do not permit claims before current WeChat identity is verified', async () => {
  api('user-a','workspace-a'); await connect(); saveTask(task); await synchronize()
  const {runtime,request}=coldStart(); await runtime.connect()
  await expect(runtime.claimLicense('TS-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD')).rejects.toThrow('WECHAT_IDENTITY_REQUIRED')
  expect(request.mock.calls.some(([value])=>value.url.endsWith('/licenses/claim'))).toBe(false)
  expect(runtime.getTask(task.id)).toEqual(task)
})

test('one startup attempt lets pages await identity and licensing; later page shows never auto-login', async () => {
  const {runtime,request}=coldStart('new-session')
  const client=require('../../../core/api/client')
  const sessions=require('../../../core/session/storage').sessionStorage
  let session: any = {}
  sessions.read.mockImplementation(async()=>({...session}))
  let finish!: (value: any)=>void
  client.ensureWechatSession.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve})).mockResolvedValue({id:'openid-user'})
  request.mockImplementation(async ({url}:any)=>url.endsWith('/licenses/current')?null:response)
  const start=(runtime as any).startWechatIdentity
  expect(typeof start).toBe('function')
  const pending=start(); await new Promise(resolve=>setImmediate(resolve))
  await expect(runtime.claimLicense('TS-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD')).rejects.toThrow('WECHAT_IDENTITY_REQUIRED')
  const second=start()
  let pageFinished=false
  const page=runtime.connect().then(()=>{pageFinished=true})
  await new Promise(resolve=>setImmediate(resolve))
  expect(pageFinished).toBe(false)
  session={accessToken:'new-token',cacheIdentity:'new-session'}
  finish({id:'openid-user'}); await Promise.all([pending,second,page])
  expect(client.ensureWechatSession).toHaveBeenCalledTimes(2)
  expect(request.mock.calls.map(([value]:any)=>value.url)).toEqual(['/task-sprite/licenses/current'])
  client.logout.mockImplementation(async()=>{session={}})
  await runtime.signOut(); await runtime.connect(); await start()
  expect(client.ensureWechatSession).toHaveBeenCalledTimes(2)
})

test('automatic startup preserves cached offline tasks while blocking authorization claims', async () => {
  api('user-a','workspace-a'); await connect(); saveTask(task); await synchronize()
  const {runtime,request}=coldStart()
  await runtime.startWechatIdentity()
  expect(runtime.getTask(task.id)).toEqual(task)
  await expect(runtime.claimLicense('TS-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD')).rejects.toThrow('WECHAT_IDENTITY_REQUIRED')
  expect(request.mock.calls.some(([value])=>value.url.endsWith('/sync'))).toBe(false)
})

test('concurrent pages share the complete identity and license verification request', async () => {
  let finish!: (value: any)=>void
  jest.mocked(ensureWechatSession).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
  api('user-a',null)
  const first=connect()
  let secondFinished = false
  const second=connect().then(() => {secondFinished=true})
  await new Promise(resolve=>setImmediate(resolve))
  expect(secondFinished).toBe(false)
  finish({id:'user-a'});await Promise.all([first,second])
  expect(ensureWechatSession).toHaveBeenCalledTimes(1)
  expect(jest.mocked(apiRequest).mock.calls.filter(([value])=>value.url.endsWith('/licenses/current'))).toHaveLength(1)
})


test('automatic identity verification cannot combine an earlier user with a newly logged-in workspace', async () => {
  const {createSessionClient}=jest.requireActual<typeof import('../../../core/session/auth')>('../../../core/session/auth')
  let stored: import('../../../core/session/auth').StoredSession = {}
  let loginCount=0, prepareCount=0
  let runtime!: typeof import('./runtime')
  const request=jest.fn(async (options:any):Promise<any> => {
    if (options.url==='/auth/wechat') {
      const user=++loginCount===1?'a':'b'
      return {statusCode:200,data:{accessToken:`token-${user}`,refreshToken:`refresh-${user}`}}
    }
    const user=options.header?.Authorization==='Bearer token-b'?'b':'a'
    if (options.url==='/users/me') return {statusCode:200,data:{id:`user-${user}`}}
    if (options.url.endsWith('/licenses/current')) return {statusCode:200,data:license(`workspace-${user}`)}
    return {statusCode:200,data:response}
  })
  const client=createSessionClient({storage:{read:async()=>({...stored}),write:async value=>{stored={...value}},clear:async()=>{stored={}}},getCode:async()=> 'wx-code',request})
  jest.isolateModules(()=>{
    const taro=require('@tarojs/taro').default
    taro.getStorageSync.mockImplementation((key:string)=>storage[key])
    taro.setStorageSync.mockImplementation((key:string,value:unknown)=>{storage[key]=value})
    const sessions=require('../../../core/session/storage').sessionStorage
    sessions.read.mockImplementation(async()=>({...stored}))
    const adapter=require('../../../core/api/client')
    adapter.apiRequest.mockImplementation((options:any)=>client.apiRequest(options))
    adapter.ensureWechatSession.mockImplementation(()=>client.ensureWechatSession())
    adapter.prepareSession.mockImplementation(async()=>{
      if (++prepareCount===2) await client.loginWithWeChat()
      return client.prepareSession()
    })
    runtime=require('./runtime')
  })
  await runtime.startWechatIdentity()
  expect(storage['task-sprite.current-workspace.v1']).toEqual(expect.objectContaining({userId:'user-b',cacheIdentity:stored.cacheIdentity,license:license('workspace-b')}))
  expect(storage['task-sprite.tasks.v2.user-a.workspace-b']).toBeUndefined()
  expect(request.mock.calls.filter(([value])=>value.url==='/users/me').map(([value])=>value.header.Authorization)).toEqual(['Bearer token-a','Bearer token-b'])
})

test('oversized history rejection remains queued with a clear sync status',async()=>{
 api('user-a','workspace-a');await connect()
 jest.mocked(apiRequest).mockRejectedValue(new Error('HTTP_413'))
 const value={...task,activityLog:Array.from({length:1100},(_,i)=>({id:`11111111-1111-4111-8111-${String(i).padStart(12,'0')}`,action:'paused' as const,at:'2026-11-14T01:00:00Z'}))}
 saveTask(value);await synchronize()
 const React=require('react')
 const useState=jest.spyOn(React,'useState').mockImplementation((()=>[0,jest.fn()]) as any)
 const useEffect=jest.spyOn(React,'useEffect').mockImplementation(()=>{})
 try {
  const view=useSprite()
  expect(view.status).toContain('历史记录较大')
  expect(view.state.pending[task.id].task?.activityLog).toEqual(value.activityLog)
 } finally {useState.mockRestore();useEffect.mockRestore()}
})

function identityMarkup() {
  function Identity() { return createElement('span',null,useSprite().identity) }
  return renderToStaticMarkup(createElement(Identity))
}
test.each(['token-a','refreshed-token'])('same verified identity stays ready during background checks with %s',async(token)=>{
  api('user-a',null);await connect()
  expect(identityMarkup()).toBe('<span>ready</span>')
  jest.mocked(sessionStorage.read).mockResolvedValue({accessToken:token,cacheIdentity:'session-a'})
  let started!:()=>void,finish!:(value:any)=>void
  const checking=new Promise<void>(resolve=>{started=resolve})
  jest.mocked(ensureWechatSession).mockImplementationOnce(()=>{started();return new Promise<any>(resolve=>{finish=resolve})})
  const pending=connect();await checking
  expect(identityMarkup()).toBe('<span>ready</span>')
  finish({id:'user-a'});await pending
  expect(identityMarkup()).toBe('<span>ready</span>')
  expect(ensureWechatSession).toHaveBeenCalledTimes(2)
})
test('switching session identity still waits for live verification before claims',async()=>{
  api('user-a',null);await connect()
  jest.mocked(sessionStorage.read).mockResolvedValue({accessToken:'token-b',cacheIdentity:'session-b'})
  api('user-b',null)
  let started!:()=>void,finish!:(value:any)=>void
  const checking=new Promise<void>(resolve=>{started=resolve})
  jest.mocked(ensureWechatSession).mockImplementationOnce(()=>{started();return new Promise<any>(resolve=>{finish=resolve})})
  const pending=connect();await checking
  expect(identityMarkup()).toBe('<span>checking</span>')
  await expect(claimLicense('TS-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD')).rejects.toThrow('WECHAT_IDENTITY_REQUIRED')
  finish({id:'user-b'});await pending
  expect(identityMarkup()).toBe('<span>ready</span>')
})
test('logout during a background identity check cannot restore the verified identity',async()=>{
  api('user-a',null);await connect()
  let started!:()=>void,finish!:(value:any)=>void
  const checking=new Promise<void>(resolve=>{started=resolve})
  jest.mocked(ensureWechatSession).mockImplementationOnce(()=>{started();return new Promise<any>(resolve=>{finish=resolve})})
  const pending=connect();await checking
  disconnectLocal();finish({id:'user-a'});await pending
  expect(identityMarkup()).toBe('<span>signed-out</span>')
  await expect(claimLicense('TS-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD')).rejects.toThrow('WECHAT_IDENTITY_REQUIRED')
})

test('a restored different-session cache cannot inherit the previous live identity readiness',async()=>{
  api('user-a',null);await connect()
  storage['task-sprite.current-workspace.v1']={cacheIdentity:'session-b',userId:'user-b',license:license('workspace-b'),allowed:true}
  jest.mocked(sessionStorage.read).mockResolvedValue({accessToken:'token-b',cacheIdentity:'session-b'})
  api('user-b','workspace-b')
  let started!:()=>void,finish!:(value:any)=>void
  const checking=new Promise<void>(resolve=>{started=resolve})
  jest.mocked(ensureWechatSession).mockImplementationOnce(()=>{started();return new Promise<any>(resolve=>{finish=resolve})})
  const pending=connect();await checking
  expect(identityMarkup()).toBe('<span>checking</span>')
  await expect(claimLicense('TS-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD')).rejects.toThrow('WECHAT_IDENTITY_REQUIRED')
  finish({id:'user-b'});await pending
  expect(identityMarkup()).toBe('<span>ready</span>')
})

const tick = () => new Promise(resolve => setImmediate(resolve))
test('a replacement saved during upload is drained and rebased before the queue finishes', async () => {
  api('user-a','workspace-a'); await connect()
  let finish!: (value: any) => void
  const batches: any[] = []
  jest.mocked(apiRequest).mockImplementation(async options => {
    const data = options.data as any
    batches.push(data)
    if (batches.length === 1) return new Promise(resolve => {finish=resolve}) as any
    return {cursor:2,hasMore:false,changes:[],results:data.mutations.map((m:any)=>({taskId:m.taskId,mutationId:m.mutationId,status:'accepted',revision:2}))} as any
  })
  saveTask(task)
  saveTask({...task,title:'final edit'})
  finish({cursor:1,hasMore:false,changes:[],results:batches[0].mutations.map((m:any)=>({taskId:m.taskId,mutationId:m.mutationId,status:'accepted',revision:1}))})
  await synchronize()
  expect(batches[1].mutations[0]).toEqual(expect.objectContaining({baseRevision:1,task:expect.objectContaining({title:'final edit'})}))
  expect(batches).toHaveLength(2)
})
test('foreground polls only deltas every twenty seconds and stops when hidden or signed out',async()=>{
 const runtime=require('./runtime') as typeof import('./runtime')
 jest.useFakeTimers({doNotFake:['setImmediate']})
 const batches:any[]=[]
 jest.mocked(apiRequest).mockImplementation(async({url,data})=>{
  if(url==='/users/me')return {id:'user-a'} as any
  if(url.endsWith('/licenses/current'))return license('workspace-a') as any
  if(url.endsWith('/changes/wait'))throw new Error('Unexpected long polling')
  batches.push(data);return {...response,cursor:batches.length,changes:[]} as any
 })
 try {
  runtime.showCloudSync();await tick();expect(batches).toHaveLength(1)
  await jest.advanceTimersByTimeAsync(19000);expect(batches).toHaveLength(1)
  await jest.advanceTimersByTimeAsync(1000);expect(batches).toHaveLength(2)
  expect(batches[1]).toEqual({cursor:1,mutations:[]})
  runtime.hideCloudSync();await jest.advanceTimersByTimeAsync(60000);expect(batches).toHaveLength(2)
  runtime.showCloudSync();await tick();await signOut();const count=batches.length
  await jest.advanceTimersByTimeAsync(60000);expect(batches).toHaveLength(count)
 }finally{runtime.hideCloudSync();jest.useRealTimers()}
})
test('network recovery catches up failed local uploads only while foreground', async () => {
  const runtime = require('./runtime') as typeof import('./runtime')
  api('user-a','workspace-a');
  const waits: Array<(value: any) => void> = []
  let offline = true, syncs = 0
  jest.mocked(apiRequest).mockImplementation(async options => {
    if (options.url === '/users/me') return {id:'user-a'} as any
    if (options.url.endsWith('/licenses/current')) return license('workspace-a') as any
    if (options.url.endsWith('/changes/wait')) return new Promise(resolve=>waits.push(resolve)) as any
    syncs++
    if (offline) throw new Error('offline')
    const data = options.data as any
    return {...response,cursor:1,results:data.mutations.map((m:any)=>({taskId:m.taskId,mutationId:m.mutationId,status:'accepted',revision:1}))} as any
  })
  offline = false; runtime.showCloudSync(); await tick(); syncs = 0; offline = true
  saveTask(task); await synchronize()
  expect(getTask(task.id)?.title).toBe(task.title)
  offline = false
  runtime.showCloudSync(); await tick()
  expect(syncs).toBe(2)
  runtime.hideCloudSync()
  runtime.recoverCloudSync(); await tick()
  expect(syncs).toBe(2)
  waits.forEach(resolve=>resolve({revision:1,changed:false})); await tick()
})

test('failed replacement license preserves the existing foreground polling workspace',async()=>{
 const runtime=require('./runtime') as typeof import('./runtime')
 jest.useFakeTimers({doNotFake:['setImmediate']})
 let syncs=0
 jest.mocked(apiRequest).mockImplementation(async({url})=>{
  if(url==='/users/me')return {id:'user-a'} as any
  if(url.endsWith('/licenses/current'))return license('workspace-a') as any
  if(url.endsWith('/licenses/claim'))throw new Error('HTTP_400')
  syncs++;return response as any
 })
 try{
  runtime.showCloudSync();await tick();expect(syncs).toBe(1)
  await expect(claimLicense('TS-ABCD-EFGH-IJKL-MNOP-QRST-UVWX')).rejects.toThrow()
  await jest.advanceTimersByTimeAsync(20000);expect(syncs).toBe(2)
 }finally{runtime.hideCloudSync();jest.useRealTimers()}
})
test('hiding during license verification blocks catch-up and hidden local uploads until show', async () => {
  const runtime = require('./runtime') as typeof import('./runtime')
  let finish!: (value:any)=>void
  const waits: Array<(value:any)=>void> = []
  let defer = false, syncs = 0
  jest.mocked(apiRequest).mockImplementation(async ({url,data}) => {
    if (url === '/users/me') return {id:'user-a'} as any
    if (url.endsWith('/licenses/current')) return defer ? new Promise(resolve=>{finish=resolve}) as any : license('workspace-a') as any
    if (url.endsWith('/changes/wait')) return new Promise(resolve=>waits.push(resolve)) as any
    syncs++
    return {...response,results:(data as any).mutations.map((m:any)=>({taskId:m.taskId,mutationId:m.mutationId,status:'accepted',revision:1}))} as any
  })
  runtime.showCloudSync(); await tick()
  defer = true
  runtime.recoverCloudSync(); await tick()
  runtime.hideCloudSync()
  const before = syncs
  finish(license('workspace-a')); await tick()
  saveTask(task); await tick()
  expect(syncs).toBe(before)
  expect(getTask(task.id)?.title).toBe(task.title)
  defer = false
  runtime.showCloudSync(); await tick()
  expect(syncs).toBe(before+1)
  runtime.hideCloudSync()
  waits.forEach(resolve=>resolve({revision:0,changed:false})); await tick()
})
test('an old upload rejection cannot disable a successfully restored foreground workspace', async () => {
  const runtime = require('./runtime') as typeof import('./runtime')
  let rejectOld!: (error:Error)=>void
  let deferNext = false
  const waits: Array<(value:any)=>void> = []
  jest.mocked(apiRequest).mockImplementation(async ({url,data}) => {
    if (url === '/users/me') return {id:'user-a'} as any
    if (url.endsWith('/licenses/current')) return license('workspace-a') as any
    if (url.endsWith('/changes/wait')) return new Promise(resolve=>waits.push(resolve)) as any
    if (deferNext) { deferNext = false; return new Promise((_,reject)=>{rejectOld=reject}) as any }
    return {...response,results:(data as any).mutations.map((m:any)=>({taskId:m.taskId,mutationId:m.mutationId,status:'accepted',revision:1}))} as any
  })
  runtime.showCloudSync(); await tick()
  deferNext = true
  saveTask(task)
  const old = synchronize()
  runtime.hideCloudSync()
  runtime.showCloudSync(); await tick()
  rejectOld(new Error('HTTP_403')); await old
  expect(() => saveTask({...task,title:'still authorized'})).not.toThrow()
  await synchronize()
  runtime.hideCloudSync()
  waits.forEach(resolve=>resolve({revision:0,changed:false})); await tick()
})
test('foreground startup retries service failure without another show or network event and stops on hide', async () => {
  const runtime = require('./runtime') as typeof import('./runtime')
  jest.useFakeTimers({doNotFake:['setImmediate']})
  let offline = true, profiles = 0, syncs = 0
  const waits: Array<(value:any)=>void> = []
  jest.mocked(apiRequest).mockImplementation(async ({url}) => {
    if (url === '/users/me') { profiles++; if (offline) throw new Error('HTTP_503'); return {id:'user-a'} as any }
    if (url.endsWith('/licenses/current')) return license('workspace-a') as any
    if (url.endsWith('/changes/wait')) return new Promise(resolve=>waits.push(resolve)) as any
    syncs++; return response as any
  })
  try {
    runtime.showCloudSync(); await tick()
    expect(profiles).toBe(1)
    offline = false
    await jest.advanceTimersByTimeAsync(3000); await tick()
    expect(syncs).toBe(1)
    expect(waits).toHaveLength(0)
    runtime.hideCloudSync()
    offline = true
    runtime.showCloudSync(); await tick()
    runtime.hideCloudSync()
    const before = profiles
    await jest.advanceTimersByTimeAsync(60000); await tick()
    expect(profiles).toBe(before)
    waits.forEach(resolve=>resolve({revision:0,changed:false})); await tick()
  } finally { runtime.hideCloudSync(); jest.useRealTimers() }
})

test('unchanged background polls do not rewrite cached tasks or publish a transient syncing status',async()=>{
 const runtime=require('./runtime') as typeof import('./runtime')
 jest.useFakeTimers({doNotFake:['setImmediate']})
 api('user-a','workspace-a')
 try{
  runtime.showCloudSync();await tick()
  jest.mocked(Taro.setStorageSync).mockClear()
  await jest.advanceTimersByTimeAsync(20000)
  expect(jest.mocked(Taro.setStorageSync).mock.calls.filter(([key])=>key.startsWith('task-sprite.tasks.'))).toHaveLength(0)
 }finally{runtime.hideCloudSync();jest.useRealTimers()}
})

test('viewing an existing code keeps the home workspace and sync indicator visible', async () => {
  const runtime = require('./runtime') as typeof import('./runtime')
  const current = license('workspace-a')
  api('user-a', 'workspace-a')
  runtime.showCloudSync()
  await connect()
  let finish!: (value: unknown) => void
  jest.mocked(apiRequest).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  function HomeState() {
    const { canSync, status } = useSprite()
    return createElement('span', null, canSync ? status : '尚未授权')
  }
  const before = renderToStaticMarkup(createElement(HomeState))
  expect(before).toContain('已同步')
  const pending = runtime.issueLicense()
  await tick()
  expect(apiRequest).toHaveBeenLastCalledWith({url:'/task-sprite/licenses/issue',method:'POST'})
  const whileLoading = renderToStaticMarkup(createElement(HomeState))
  finish({code:'TS-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD',license:current})
  await pending
  runtime.hideCloudSync()
  expect(whileLoading).toBe(before)
  expect(renderToStaticMarkup(createElement(HomeState))).toBe(before)
})
