import type { AuthTokens, UserProfile } from '@template/contracts'

export interface StoredSession {
  accessToken?: string
  refreshToken?: string
  cacheIdentity?: string
}

export interface SessionStorage {
  read(): Promise<StoredSession>
  write(session: StoredSession): Promise<void>
  clear(): Promise<void>
}

export interface RequestOptions {
  url: string
  registerCancel?: (cancel: () => void) => void
  timeout?: number
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  data?: unknown
  header?: Record<string, string>
}

export interface Response<T = unknown> {
  statusCode: number
  data: T
  header?: Record<string, string | number>
}

export interface SessionDependencies {
  request<T>(options: RequestOptions): Promise<Response<T>>
  getCode(): Promise<string>
  storage: SessionStorage
}

export function createSessionClient(deps: SessionDependencies) {
  let generation = 0
  let retryUntil = 0
  let profileCache: {generation:number;profile:UserProfile;expires:number;scope?:string} | undefined
  async function send<T>(options: RequestOptions): Promise<Response<T>> {
    if (Date.now() < retryUntil) throw new Error('HTTP_429')
    const response = await deps.request<T>(options)
    if (response.statusCode === 429) {
      const seconds = Number(response.header?.['Retry-After'] ?? response.header?.['retry-after'])
      retryUntil = Date.now() + (Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds,300) : 60) * 1000
      throw new Error('HTTP_429')
    }
    return response
  }
  let identifying: { generation: number; promise: Promise<UserProfile> } | undefined
  let mutations: Promise<unknown> = Promise.resolve()
  let pendingRefresh: { generation: number; scope?: string; token?: string; promise: Promise<boolean> } | undefined
  const sameScope = (first: StoredSession, second: StoredSession) => first.cacheIdentity === second.cacheIdentity
  function mutate<T>(operation: () => Promise<T>): Promise<T> {
    const result = mutations.then(operation)
    mutations = result.catch(() => undefined)
    return result
  }
  async function prepareSession(): Promise<StoredSession> {
    const attempt = generation
    return mutate(async () => {
      const session = await deps.storage.read()
      if (attempt !== generation) throw new Error('AUTH_REQUIRED')
      if (session.accessToken && !session.cacheIdentity) {
        session.cacheIdentity = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`
        await deps.storage.write(session)
      }
      return session
    })
  }
  async function owns(initial: StoredSession, attempt: number): Promise<boolean> {
    const current = await deps.storage.read()
    return attempt === generation && sameScope(initial, current) && current.refreshToken === initial.refreshToken
  }
  async function clearOwned(initial: StoredSession, attempt: number): Promise<void> {
    await mutate(async () => { if (await owns(initial, attempt) && attempt === generation) await deps.storage.clear() })
  }
  async function refreshSession(): Promise<boolean> {
    const attempt = generation, initial = await deps.storage.read()
    if (attempt !== generation) return false
    if (pendingRefresh?.generation === attempt && pendingRefresh.scope === initial.cacheIdentity && pendingRefresh.token === initial.refreshToken) return pendingRefresh.promise
    const work = { generation: attempt, scope: initial.cacheIdentity, token: initial.refreshToken, promise: Promise.resolve(false) }
    pendingRefresh = work
    work.promise = (async () => {
      if (!initial.refreshToken) { await clearOwned(initial, attempt); return false }
      try {
        const result = await send<AuthTokens>({ url: '/auth/refresh', method: 'POST', data: { refreshToken: initial.refreshToken } })
        if (result.statusCode === 401 || result.statusCode === 403) { await clearOwned(initial,attempt); return false }
        if (result.statusCode !== 200) throw new Error(`HTTP_${result.statusCode}`)
        return await mutate(async () => {
          if (!(await owns(initial, attempt)) || attempt !== generation) return false
          await deps.storage.write({ accessToken: result.data.accessToken, refreshToken: result.data.refreshToken, ...(initial.cacheIdentity ? {cacheIdentity: initial.cacheIdentity} : {}) })
          return true
        })
      } finally { if (pendingRefresh === work) pendingRefresh = undefined }
    })()
    return work.promise
  }
  async function apiRequest<T>(options: RequestOptions): Promise<T> {
    const attempt = generation, initial = await deps.storage.read()
    if (attempt !== generation) throw new Error('AUTH_REQUIRED')
    const header: Record<string, string> = { ...options.header }
    if (initial.accessToken) header.Authorization = `Bearer ${initial.accessToken}`
    const result = await send<T>({ ...options, header })
    let current = await deps.storage.read()
    if (attempt !== generation || !sameScope(initial, current)) throw new Error('AUTH_REQUIRED')
    if (result.statusCode !== 401) {
      if (result.statusCode >= 400) throw new Error(`HTTP_${result.statusCode}`)
      return result.data
    }
    const ready = current.accessToken && current.accessToken !== initial.accessToken ? true : await refreshSession()
    current = await deps.storage.read()
    if (!ready || attempt !== generation || !sameScope(initial, current)) throw new Error('AUTH_REQUIRED')
    const retrySession = current
    const retry = await send<T>({ ...options, header: { ...options.header, Authorization: `Bearer ${current.accessToken}` } })
    current = await deps.storage.read()
    if (attempt !== generation || !sameScope(initial, current)) throw new Error('AUTH_REQUIRED')
    if (retry.statusCode === 401) {
      await clearOwned(retrySession, attempt)
      throw new Error('AUTH_REQUIRED')
    }
    if (retry.statusCode >= 400) throw new Error(`HTTP_${retry.statusCode}`)
    return retry.data
  }
  async function loginWithWeChat(): Promise<void> {
    const attempt = ++generation
    const code = await deps.getCode()
    if (attempt !== generation) throw new Error('AUTH_REQUIRED')
    if (!code) throw new Error('WECHAT_CODE_REQUIRED')
    const result = await send<AuthTokens>({ url: '/auth/wechat', method: 'POST', data: { code } })
    if (result.statusCode !== 200 && result.statusCode !== 201) throw new Error('WECHAT_LOGIN_FAILED')
    await mutate(async () => {
      if (attempt !== generation) throw new Error('AUTH_REQUIRED')
      await deps.storage.write({ accessToken: result.data.accessToken, refreshToken: result.data.refreshToken, cacheIdentity: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}` })
    })
  }
  async function logout(): Promise<void> {
    const attempt = ++generation
    const initial = await mutate(async (): Promise<StoredSession> => {
      if (attempt !== generation) return {}
      const current = await deps.storage.read()
      if (attempt !== generation) return {}
      await deps.storage.clear()
      return current
    })
    try {
      if (initial.refreshToken) await send({ url: '/auth/logout', method: 'POST', data: { refreshToken: initial.refreshToken } })
    } catch { /* Local logout is complete; remote revocation is best effort. */ }
  }
  function ensureWechatSession(): Promise<UserProfile> {
    if (identifying?.generation === generation) return identifying.promise
    const work = {generation, promise: Promise.resolve({} as UserProfile)}
    identifying = work
    work.promise = (async () => {
      const session = await prepareSession()
      if (work.generation !== generation) throw new Error('AUTH_REQUIRED')
      if (profileCache?.generation === generation && profileCache.scope === session.cacheIdentity && profileCache.expires > Date.now()) return profileCache.profile
      if (!session.accessToken) {
        const login = loginWithWeChat()
        work.generation = generation
        await login
      }
      if (work.generation !== generation) throw new Error('AUTH_REQUIRED')
      const profile = await apiRequest<UserProfile>({url:'/users/me'})
      if (work.generation !== generation) throw new Error('AUTH_REQUIRED')
      if (!profile?.id) throw new Error('WECHAT_IDENTITY_REQUIRED')
      profileCache = {generation,profile,scope:session.cacheIdentity,expires:Date.now()+300000}
      return profile
    })().finally(() => { if (identifying === work) identifying = undefined })
    return work.promise
  }
  return { apiRequest, loginWithWeChat, refreshSession, logout, prepareSession, ensureWechatSession }
}
