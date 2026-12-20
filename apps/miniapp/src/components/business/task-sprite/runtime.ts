import { useEffect, useState } from 'react'
import Taro from '@tarojs/taro'
import type { SpriteLicenseReceipt, SpriteTask, SpriteSyncResponse } from '@template/contracts'
import { apiRequest, prepareSession, ensureWechatSession, logout } from '../../../core/api/client'
import { sessionStorage } from '../../../core/session/storage'
import { formatDuration, elapsedSeconds } from './task-tools'
import { normalizeLicenseCode, type SpriteLicenseStatus } from './license'
import { applySync, editTask, emptyState, syncBatch, type SpriteState } from './state'
const key = (user: string, workspace: string) => `task-sprite.tasks.v2.${user}.${workspace}`
const CURRENT = 'task-sprite.current-workspace.v1'
interface WorkspacePointer { cacheIdentity: string; userId: string; license: SpriteLicenseStatus | null; allowed: boolean }
let userId = '', sessionToken = '', sessionIdentity = '', account = ''
let license: SpriteLicenseStatus | null = null
export type WechatIdentity = 'checking' | 'ready' | 'failed' | 'signed-out'
let identity: WechatIdentity = 'checking'
let startup: Promise<boolean> | undefined
let connecting: {epoch: number; generation: number; promise: Promise<void>} | undefined
let recognizing: {epoch: number; generation: number; promise: Promise<boolean>} | undefined
let allowed = false, verified = false
let state = emptyState()
let status = '登录后输入授权码，开启云同步'
let running: { epoch: number; generation: number; promise: Promise<void> } | undefined
let generation = 0
let foreground = false
let hidden = false
let lifecycleEpoch = 0
let receiverEpoch = 0
let receiver: {epoch: number; promise: Promise<void>; cancel?: () => void} | undefined
let requested = false
let syncFailed = false
let syncedAt = 0
let syncRetryAt = 0
let connectionRetry: ReturnType<typeof setTimeout> | undefined
let retryDelay = 3000
function clearConnectionRetry(): void {
  if (connectionRetry !== undefined) clearTimeout(connectionRetry)
  connectionRetry = undefined
}
function connectForeground(retry = false): void {
  clearConnectionRetry()
  const epoch = lifecycleEpoch
  void (retry ? retryWechatIdentity() : connect()).then(() => {
    if (!foreground || hidden || epoch !== lifecycleEpoch || identity === 'signed-out') return
    startReceiver()
    if (identity !== 'failed' && identity !== 'checking') { retryDelay = 3000; return }
    clearConnectionRetry()
    const current = generation
    connectionRetry = setTimeout(() => {
      connectionRetry = undefined
      if (foreground && !hidden && epoch === lifecycleEpoch && current === generation) connectForeground(true)
    }, retryDelay)
    retryDelay = Math.min(retryDelay * 2, 30000)
  })
}
export function hideCloudSync(): void { clearConnectionRetry(); retryDelay = 3000; foreground = false; hidden = true; lifecycleEpoch++; receiverEpoch++; receiver?.cancel?.(); receiver = undefined }
export function recoverCloudSync(): void { if (foreground) showCloudSync() }
export function showCloudSync(): void {
  foreground = true; hidden = false
  connectForeground()
}
// Cloud is authoritative. Poll only deltas while visible; mutations remain a small outbox.
function startReceiver(): void {
  if (!foreground || receiver || !account || !verified || !allowed) return
  const epoch=receiverEpoch,current=generation
  const active=()=>foreground && !hidden && epoch===receiverEpoch && current===generation && allowed && verified
  const work:{epoch:number;promise:Promise<void>;cancel?:()=>void}={epoch,promise:Promise.resolve()}
  receiver=work
  work.promise=(async()=>{
    let delay=20000
    while(active()) {
      await new Promise<void>(resolve=>{const timer=setTimeout(resolve,delay);work.cancel=()=>{clearTimeout(timer);resolve()}})
      if(!active())return
      await synchronize()
      delay=syncFailed?Math.min(delay*2,120000):20000
    }
  })().finally(()=>{if(receiver===work)receiver=undefined})
}
const listeners = new Set<() => void>()
const notify = () => listeners.forEach(listener => listener())
export const uniqueId = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`
export const getWorkspaceVersion = () => generation
export const getLicenseStatus = () => license
const licenseActive = () => !!license && Date.parse(license.expiresAt) > Date.now()
function clearVisible() {
  clearConnectionRetry()
  receiverEpoch++; receiver?.cancel?.(); receiver = undefined; requested = false
  syncedAt=0; syncRetryAt=0
  generation++; account = ''; userId = ''; license = null; allowed = false; verified = false; state = emptyState()
}
function rememberWorkspace() {
  if (sessionIdentity && userId) Taro.setStorageSync(CURRENT, { cacheIdentity: sessionIdentity, userId, license, allowed } satisfies WorkspacePointer)
}
function restoreWorkspace() {
  if (!sessionIdentity) return
  const previous = Taro.getStorageSync(CURRENT) as WorkspacePointer | undefined
  if (!previous || previous.cacheIdentity !== sessionIdentity || !previous.userId) return
  userId = previous.userId
  license = previous.license
  account = license?.accountId || ''
  state = account ? Taro.getStorageSync(key(userId, account)) || emptyState() : emptyState()
  allowed = previous.allowed && licenseActive()
  // Cached authorization permits local edits; cloud uploads require a live check.
  verified = false
}
function commit(next: SpriteState) {
  if (!sessionToken) throw new Error('AUTH_REQUIRED')
  if (!account || !allowed || !licenseActive()) throw new Error('LICENSE_REQUIRED')
  Taro.setStorageSync(key(userId, account), next)
  state = next
  notify()
}
function applyLicense(value: SpriteLicenseStatus | null) {
  const workspaceChanged=account !== (value?.accountId || '')
  if (workspaceChanged) {
    syncedAt=0;syncRetryAt=0
    receiverEpoch++; receiver?.cancel?.(); receiver = undefined
    generation++
    account = value?.accountId || ''
    state = account ? Taro.getStorageSync(key(userId, account)) || emptyState() : emptyState()
  }
  license = value
  allowed = licenseActive()
  if(!value)status='输入授权码，开启云同步'
  else if(!allowed)status='授权已到期，请更新授权码'
  else if(workspaceChanged || !syncedAt)status='正在连接云端任务…'
  rememberWorkspace()
  notify()
}
export function connect(): Promise<void> {
  if (hidden) return Promise.resolve()
  if (recognizing?.epoch === lifecycleEpoch && recognizing.generation === generation) return recognizing.promise.then(() => undefined)
  return connectCurrentSession()
}
function connectCurrentSession(): Promise<void> {
  if (hidden) return Promise.resolve()
  if (connecting?.epoch === lifecycleEpoch && connecting.generation === generation) return connecting.promise
  const work = {epoch: lifecycleEpoch, generation, promise: Promise.resolve()}
  connecting = work
  work.promise = connectSession(work).finally(() => { if (connecting === work) connecting = undefined })
  return work.promise
}
async function connectSession(work: {epoch: number; generation: number}): Promise<void> {
  let attempt = work.generation
  const active = () => !hidden && work.epoch === lifecycleEpoch && attempt === generation
  const advance = () => {
    const previous = attempt
    attempt = work.generation = generation
    if (recognizing?.generation === previous) recognizing.generation = generation
  }
  let session
  try { session = await prepareSession() } catch {
    if (active()) { identity = 'failed'; notify() }
    return
  }
  if (!active()) return
  if (!session.accessToken) { if (identity !== 'checking') disconnectLocal(); return }
  // Keep only the same live-confirmed identity visible while revalidating it.
  const sameVerifiedIdentity = identity === 'ready' && !!userId && !!sessionIdentity && sessionIdentity === session.cacheIdentity
  if (!sameVerifiedIdentity) identity = 'checking'
  if (sessionToken !== session.accessToken || sessionIdentity !== (session.cacheIdentity || '')) {
    if (!sessionIdentity || sessionIdentity !== session.cacheIdentity) {
      clearVisible(); sessionIdentity = session.cacheIdentity || ''; restoreWorkspace()
    }
    sessionToken = session.accessToken; advance(); notify()
  }
  notify()
  if (!active()) return
  try {
    const profile = await ensureWechatSession()
    if (!active()) return
    if (userId && userId !== profile.id) { clearVisible(); advance() }
    const currentSession = await sessionStorage.read()
    if (!active()) return
    if (currentSession.cacheIdentity !== sessionIdentity) { disconnectLocal(); return }
    userId = profile.id
    identity = 'ready'; notify()
    if (!active()) return
    const value = await apiRequest<SpriteLicenseStatus | null>({ url: '/task-sprite/licenses/current' })
    if (!active()) return
    const latest = await sessionStorage.read()
    if (!active()) return
    if (latest.cacheIdentity !== sessionIdentity) { disconnectLocal(); return }
    sessionToken = latest.accessToken || ''
    verified = true
    applyLicense(value)
    advance()
    await synchronize()
    startReceiver()
  } catch (error) {
    if (!active()) return
    if (error instanceof Error && error.message === 'AUTH_REQUIRED') disconnectLocal()
    else { if (!sameVerifiedIdentity) identity = 'failed'; status = error instanceof Error && error.message==='HTTP_429' ? '请求较多，稍后自动重试' : '连接暂不可用，稍后自动重试'; notify() }
  }
}
export function startWechatIdentity(): Promise<boolean> {
  if (!startup) startup = retryWechatIdentity()
  return startup
}
export function retryWechatIdentity(): Promise<boolean> {
  if (hidden) return Promise.resolve(false)
  if (recognizing?.epoch === lifecycleEpoch && recognizing.generation === generation) return recognizing.promise
  const work = {epoch: lifecycleEpoch, generation, promise: Promise.resolve(false)}
  recognizing = work
  identity = 'checking'; notify()
  work.promise = (async () => {
    try {
      const session = await prepareSession()
      if (hidden || work.epoch !== lifecycleEpoch || work.generation !== generation) return false
      if (session.accessToken) {
        await connectCurrentSession()
        return (identity as WechatIdentity) === 'ready'
      }
      await ensureWechatSession()
      if (hidden || work.epoch !== lifecycleEpoch || work.generation !== generation) return false
      await connectCurrentSession()
      return (identity as WechatIdentity) === 'ready'
    } catch {
      if (hidden || work.epoch !== lifecycleEpoch || work.generation !== generation) return false
      identity = 'failed'; status = '微信身份识别未完成，请检查网络后重试'; notify()
      return false
    } finally { if (recognizing === work) recognizing = undefined }
  })()
  return work.promise
}
export async function claimLicense(code: string): Promise<SpriteLicenseStatus> {
  const normalized = normalizeLicenseCode(code)
  const result = await updateLicense(async () => ({
    license: await apiRequest<SpriteLicenseStatus>({ url: '/task-sprite/licenses/claim', method: 'POST', data: { code: normalized } })
  }), '正在校验授权码…', '授权未完成，请检查授权码后重试')
  return result.license
}
export function issueLicense(): Promise<SpriteLicenseReceipt> {
  return updateLicense(
    () => apiRequest<SpriteLicenseReceipt>({ url: '/task-sprite/licenses/issue', method: 'POST' }),
    '正在获取授权码…', '授权码未获取成功，请重试', true
  )
}
async function updateLicense<T extends { license: SpriteLicenseStatus }>(request: () => Promise<T>, pending: string, failure: string, keepWorkspace = false): Promise<T> {
  if (identity !== 'ready' || !sessionToken || !userId) throw new Error('WECHAT_IDENTITY_REQUIRED')
  const claimGeneration = generation, claimScope = sessionIdentity
  const currentSession = await sessionStorage.read()
  if (claimGeneration !== generation || claimScope !== sessionIdentity || identity !== 'ready' || currentSession.cacheIdentity !== sessionIdentity || !currentSession.accessToken) throw new Error('WECHAT_IDENTITY_REQUIRED')
  if (keepWorkspace && license) {
    const result = await request()
    if (claimGeneration !== generation || claimScope !== sessionIdentity || result.license.accountId !== account) throw new Error('SESSION_CHANGED')
    return result
  }
  // Invalidate outstanding profile/sync/decomposition work before changing workspace.
  receiverEpoch++; receiver?.cancel?.(); receiver = undefined
  const attempt = ++generation
  const wasVerified = verified
  allowed = false; verified = false
  status = pending; notify()
  try {
    const result = await request()
    if (attempt !== generation) throw new Error('SESSION_CHANGED')
    verified = true
    applyLicense(result.license)
    await synchronize()
    if (claimScope !== sessionIdentity || account !== result.license.accountId) throw new Error('SESSION_CHANGED')
    startReceiver()
    return result
  } catch (error) {
    if (attempt === generation) { allowed = licenseActive(); verified = wasVerified; status = failure; notify(); startReceiver() }
    throw error
  }
}
export async function signOut(): Promise<void> {
  const pending = logout()
  disconnectLocal()
  try { await pending } catch { /* Preserve local sign-out if storage or remote revocation fails. */ }
}
export function disconnectLocal(): void {
  clearVisible(); identity = 'signed-out'; sessionToken = ''; sessionIdentity = ''; status = '登录后输入授权码，开启云同步'; notify()
}
export function synchronize(): Promise<void> {
  if (hidden || !account || !allowed || !verified || !licenseActive()) return Promise.resolve()
  if (running?.epoch === lifecycleEpoch && running.generation === generation) { requested = true; return running.promise }
  if (Date.now()<syncRetryAt || (!syncBatch(state).length && Date.now()-syncedAt<15000)) return Promise.resolve()
  const current = generation, workspace = account, epoch = lifecycleEpoch
  const work = { epoch, generation: current, promise: Promise.resolve() }
  running = work
  work.promise = (async () => {
    syncFailed = false
    const previousStatus=status
    const userSave=syncBatch(state).length>0
    if(userSave || !syncedAt){status=userSave?'保存中…':'正在读取云端任务…';notify()}
    try {
      let previousPayload: string|undefined
      for (let round=0;round<5;round++) {
        if (hidden || epoch !== lifecycleEpoch) return
        requested = false
        const cursor = state.cursor, batch = syncBatch(state)
        const payload=JSON.stringify(batch.map(({mutationId,taskId,deleted})=>({mutationId,taskId,deleted})))
        if(batch.length && payload===previousPayload)throw new Error('SYNC_NO_PROGRESS')
        previousPayload=payload
        const response = await apiRequest<SpriteSyncResponse>({ url: '/task-sprite/sync', method: 'POST', header: { 'X-Task-Sprite-Account': workspace }, data: { cursor, mutations: batch } })
        if (hidden || epoch !== lifecycleEpoch || current !== generation) return
        const next=applySync(state,response)
        if(JSON.stringify(next)!==JSON.stringify(state))commit(next)
        if (response.cursor === cursor && (response.hasMore || (batch.length > 0 && JSON.stringify(batch) === JSON.stringify(syncBatch(state))))) throw new Error('SYNC_NO_PROGRESS')
        if (!response.hasMore && !syncBatch(state).length) break
        requested = false
      }
      syncedAt=Date.now(); syncRetryAt=0
      status = syncBatch(state).length ? '还有修改待同步，稍后自动继续' : '已同步 · 云端任务已更新'
    } catch (error) {
      if (hidden || epoch !== lifecycleEpoch || current !== generation) return
      syncFailed = true
      if (error instanceof Error && error.message === 'AUTH_REQUIRED') disconnectLocal()
      else if (error instanceof Error && error.message === 'HTTP_403') { allowed = false; verified = false; rememberWorkspace(); status = '云同步授权不可用，请查看授权与设备' }
      else if (error instanceof Error && error.message === 'HTTP_429') { syncRetryAt=Date.now()+60000; status='请求较多，稍后自动重试' }
      else if (error instanceof Error && error.message === 'HTTP_413') status = '任务历史记录较大，暂时无法上传；完整记录已保存在本机，请联系支持'
      else status = '同步未完成，修改保存在本机，联网后重试'
    } finally { if (running === work) running = undefined; if(status!==previousStatus || userSave)notify() }
  })()
  return work.promise
}
export function saveTask(task: SpriteTask): void { commit(editTask(state, task, uniqueId())); void synchronize() }
export function saveTasks(tasks: SpriteTask[]): void { if(!tasks.length||tasks.length>30)throw new Error("每次请选择1–30项任务"); let next=state; for(const task of tasks) next=editTask(next,task,uniqueId()); commit(next); void synchronize() }
export function removeTask(id: string): void { commit(editTask(state, null, uniqueId(), id)); void synchronize() }
export function getTask(id: string): SpriteTask | undefined { return state.tasks[id]?.task ?? undefined }
export function useSprite() {
  const [, render] = useState(0)
  useEffect(() => { const listener = () => render(value => value + 1); listeners.add(listener); return () => { listeners.delete(listener) } }, [])
  return { identity, account, authenticated: !!sessionToken, license, canSync: allowed && licenseActive(), state, status, busy: !!running }
}
export function timing(task: SpriteTask): string {
  if (!task.startedAt) return '尚未开始计时'
  const seconds = elapsedSeconds(task)
  const duration = formatDuration(seconds)
  return `${task.completedAt ? '总用时' : '已用时'} ${duration}`
}
export function taskStatus(task: SpriteTask): string {
  if (task.status === 'completed') return '已完成'
  if (task.inProgress) return task.executionState === 'waiting' ? '等待结果' : '执行中'
  if (task.dueDate && Date.now() > new Date(`${task.dueDate}T${task.dueTime || '23:59'}:00`).getTime()) return '逾期提醒'
  return '接下来'
}
