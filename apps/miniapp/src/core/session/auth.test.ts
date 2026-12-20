import { createSessionClient, type StoredSession } from './auth'

describe('miniapp session client', () => {
  const state: StoredSession = {}
  const storage = {
    read: jest.fn(async () => ({ ...state })),
    write: jest.fn(async (value: typeof state) => { Object.assign(state, value) }),
    clear: jest.fn(async () => { delete state.accessToken; delete state.refreshToken; delete state.cacheIdentity })
  }
  const request = jest.fn()
  const getCode = jest.fn(async () => 'wx-code')

  beforeEach(() => {
    jest.clearAllMocks()
    delete state.accessToken
    delete state.refreshToken
    delete state.cacheIdentity
  })

  function client() { return createSessionClient({ request, getCode, storage }) }

  it('logs in with a WeChat code and stores backend tokens', async () => {
    request.mockResolvedValueOnce({ statusCode: 200, data: { accessToken: 'access', refreshToken: 'refresh', expiresIn: 900 } })
    await client().loginWithWeChat()
    expect(getCode).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ url: '/auth/wechat', data: { code: 'wx-code' } }))
    expect(state).toEqual({ accessToken: 'access', refreshToken: 'refresh', cacheIdentity: expect.any(String) })
  })

  it('adds the access token to requests', async () => {
    Object.assign(state, { accessToken: 'access', refreshToken: 'refresh' })
    request.mockResolvedValueOnce({ statusCode: 200, data: { id: 'me' } })
    await expect(client().apiRequest({ url: '/users/me', method: 'GET' })).resolves.toEqual({ id: 'me' })
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ header: { Authorization: 'Bearer access' } }))
  })

  it('refreshes once for concurrent expired requests and retries each once', async () => {
    Object.assign(state, { accessToken: 'old', refreshToken: 'refresh' })
    request.mockImplementation(async (options: { url: string; header?: Record<string, string> }) => {
      if (options.url === '/auth/refresh') return { statusCode: 200, data: { accessToken: 'new', refreshToken: 'next', expiresIn: 900 } }
      if (options.header?.Authorization === 'Bearer old') return { statusCode: 401, data: {} }
      return { statusCode: 200, data: { ok: true } }
    })
    const api = client()
    await expect(Promise.all([api.apiRequest({ url: '/a' }), api.apiRequest({ url: '/b' })]))
      .resolves.toEqual([{ ok: true }, { ok: true }])
    expect(request.mock.calls.filter(([options]) => options.url === '/auth/refresh')).toHaveLength(1)
    expect(state).toEqual({ accessToken: 'new', refreshToken: 'next' })
  })

  it('clears the session when refresh fails', async () => {
    Object.assign(state, { accessToken: 'old', refreshToken: 'refresh' })
    request.mockImplementation(async (options: { url: string }) => ({ statusCode: 401, data: { code: 'UNAUTHORIZED' } }))
    await expect(client().apiRequest({ url: '/users/me' })).rejects.toThrow('AUTH_REQUIRED')
    expect(state).toEqual({})
    expect(storage.clear).toHaveBeenCalledTimes(1)
  })

  it('clears a stale access token when no refresh token exists', async () => {
    state.accessToken = 'old'
    request.mockResolvedValueOnce({ statusCode: 401, data: {} })
    await expect(client().apiRequest({ url: '/users/me' })).rejects.toThrow('AUTH_REQUIRED')
    expect(state).toEqual({})
  })
  it('retains cache identity across token refresh and rotates it for a new explicit login', async () => {
    Object.assign(state, {accessToken:'old',refreshToken:'refresh',cacheIdentity:'old-login'})
    request.mockResolvedValueOnce({statusCode:200,data:{accessToken:'new',refreshToken:'next'}})
    await client().refreshSession()
    expect(state.cacheIdentity).toBe('old-login')
    request.mockResolvedValueOnce({statusCode:200,data:{accessToken:'login',refreshToken:'login-refresh'}})
    await client().loginWithWeChat()
    expect(state.cacheIdentity).toEqual(expect.any(String))
    expect(state.cacheIdentity).not.toBe('old-login')
  })

  it.each([true,false])('a late refresh success=%s cannot overwrite or clear a newer login', async success => {
    Object.assign(state,{accessToken:'a',refreshToken:'a-refresh',cacheIdentity:'a-scope'})
    let finish!: (value: unknown) => void
    request.mockImplementationOnce(() => new Promise(resolve => {finish=resolve}))
    const api=client(), refreshing=api.refreshSession()
    await Promise.resolve(); await Promise.resolve()
    request.mockResolvedValueOnce({statusCode:200,data:{accessToken:'b',refreshToken:'b-refresh'}})
    await api.loginWithWeChat()
    const current={...state}
    finish(success ? {statusCode:200,data:{accessToken:'late-a',refreshToken:'late-a-refresh'}} : {statusCode:401,data:{}})
    await refreshing
    expect(state).toEqual(current)
  })
  it('logout clears locally before the server responds and late refresh cannot restore it', async () => {
    Object.assign(state,{accessToken:'a',refreshToken:'a-refresh',cacheIdentity:'a-scope'})
    let finish!: (value: unknown) => void
    request.mockImplementationOnce(() => new Promise(resolve => {finish=resolve}))
    const api=client(), refreshing=api.refreshSession()
    await Promise.resolve(); await Promise.resolve()
    request.mockImplementationOnce(() => new Promise(() => {}))
    void api.logout()
    await new Promise(resolve => setImmediate(resolve))
    expect(state).toEqual({})
    finish({statusCode:200,data:{accessToken:'late-a',refreshToken:'late-a-refresh'}})
    await refreshing
    expect(state).toEqual({})
  })
  it('does not replay an old workspace claim with a newly logged-in user token', async () => {
    Object.assign(state,{accessToken:'a',refreshToken:'a-refresh',cacheIdentity:'a-scope'})
    let finish!: (value: unknown) => void
    request.mockImplementationOnce(() => new Promise(resolve => {finish=resolve}))
    const api=client(), pending=api.apiRequest({url:'/task-sprite/licenses/claim',method:'POST',data:{code:'private'}})
    await Promise.resolve(); await Promise.resolve()
    request.mockResolvedValueOnce({statusCode:200,data:{accessToken:'b',refreshToken:'b-refresh'}})
    await api.loginWithWeChat()
    finish({statusCode:401,data:{}})
    await expect(pending).rejects.toThrow('AUTH_REQUIRED')
    expect(request.mock.calls.filter(([options]) => options.url === '/task-sprite/licenses/claim')).toHaveLength(1)
    expect(state.accessToken).toBe('b')
  })
  it('an older login response cannot overwrite the latest explicit login', async () => {
    let finish!: (value: unknown) => void
    request.mockImplementationOnce(() => new Promise(resolve => {finish=resolve}))
    const api=client(), first=api.loginWithWeChat()
    await Promise.resolve(); await Promise.resolve()
    request.mockResolvedValueOnce({statusCode:200,data:{accessToken:'b',refreshToken:'b-refresh'}})
    await api.loginWithWeChat()
    finish({statusCode:200,data:{accessToken:'late-a',refreshToken:'late-a-refresh'}})
    await expect(first).rejects.toThrow('AUTH_REQUIRED')
    expect(state.accessToken).toBe('b')
  })

  it('rejects a 401 replay when persisted session scope changes outside this client', async () => {
    Object.assign(state,{accessToken:'a',refreshToken:'a-refresh',cacheIdentity:'a-scope'})
    let finish!: (value: unknown) => void
    request.mockImplementationOnce(() => new Promise(resolve => {finish=resolve}))
    const pending=client().apiRequest({url:'/task-sprite/licenses/claim',method:'POST',data:{code:'private'}})
    await Promise.resolve(); await Promise.resolve()
    Object.assign(state,{accessToken:'b',refreshToken:'b-refresh',cacheIdentity:'b-scope'})
    finish({statusCode:401,data:{}})
    await expect(pending).rejects.toThrow('AUTH_REQUIRED')
    expect(request).toHaveBeenCalledTimes(1)
    expect(state.accessToken).toBe('b')
  })
  it('a late retry 401 cannot clear a newer login', async () => {
    Object.assign(state,{accessToken:'a',refreshToken:'a-refresh',cacheIdentity:'a-scope'})
    let finish!: (value: unknown) => void
    let retried!: () => void
    const retryStarted=new Promise<void>(resolve => {retried=resolve})
    request.mockResolvedValueOnce({statusCode:401,data:{}})
      .mockResolvedValueOnce({statusCode:200,data:{accessToken:'a-next',refreshToken:'a-refresh-next'}})
      .mockImplementationOnce(() => {retried();return new Promise(resolve => {finish=resolve})})
    const api=client(),pending=api.apiRequest({url:'/a'})
    await retryStarted
    request.mockResolvedValueOnce({statusCode:200,data:{accessToken:'b',refreshToken:'b-refresh'}})
    await api.loginWithWeChat()
    finish({statusCode:401,data:{}})
    await expect(pending).rejects.toThrow('AUTH_REQUIRED')
    expect(state.accessToken).toBe('b')
  })

  it('server logout failure leaves the local session cleared', async () => {
    Object.assign(state,{accessToken:'a',refreshToken:'a-refresh',cacheIdentity:'a-scope'})
    request.mockRejectedValueOnce(new Error('network unavailable'))
    await expect(client().logout()).resolves.toBeUndefined()
    expect(state).toEqual({})
  })

  it.each(['refresh','login'])('logout clears an already-started delayed %s storage write', async operation => {
    Object.assign(state,{accessToken:'a',refreshToken:'a-refresh',cacheIdentity:'a-scope'})
    let release!: () => void, started!: () => void
    const writing=new Promise<void>(resolve => {started=resolve})
    const held=new Promise<void>(resolve => {release=resolve})
    storage.write.mockImplementationOnce(async value => {started();await held;Object.assign(state,value)})
    request.mockResolvedValueOnce({statusCode:200,data:{accessToken:'a-next',refreshToken:'next-refresh'}})
    const api=client(), pending=operation === 'refresh' ? api.refreshSession() : api.loginWithWeChat()
    await writing
    request.mockResolvedValueOnce({statusCode:200,data:{}})
    const leaving=api.logout()
    await Promise.resolve(); await Promise.resolve()
    release(); await pending; await leaving
    expect(state).toEqual({})
  })

})


describe('essential WeChat identity startup', () => {
  function setup(initial: StoredSession = {}) {
    let stored = {...initial}
    const request = jest.fn(async (options: any): Promise<any> => options.url === '/auth/wechat' ? {statusCode:200,data:{accessToken:'wechat-access',refreshToken:'wechat-refresh'}} : {statusCode:200,data:{id:'openid-user'}})
    const getCode = jest.fn(async () => 'wx-code')
    const client = createSessionClient({storage:{read:async()=>({...stored}),write:async value=>{stored={...value}},clear:async()=>{stored={}}},request,getCode})
    return {client,request,getCode,stored:()=>stored}
  }
  it('first launch obtains one WeChat session and confirms identity before returning to concurrent pages', async () => {
    const {client,request,getCode}=setup()
    const identify=(client as any).ensureWechatSession
    expect(typeof identify).toBe('function')
    const [first,second]=await Promise.all([identify(),identify()])
    expect(first.id).toBe('openid-user');expect(second.id).toBe('openid-user')
    expect(getCode).toHaveBeenCalledTimes(1)
    expect(request.mock.calls.map(([value])=>value.url)).toEqual(['/auth/wechat','/users/me'])
  })
  it('checks an existing session without another wx.login or user-profile interaction', async () => {
    const {client,request,getCode}=setup({accessToken:'existing',refreshToken:'refresh',cacheIdentity:'scope'})
    const identify=(client as any).ensureWechatSession
    expect(typeof identify).toBe('function')
    await identify()
    expect(getCode).not.toHaveBeenCalled()
    expect(request.mock.calls.map(([value])=>value.url)).toEqual(['/users/me'])
  })
  it('a startup login delayed past logout cannot restore the session', async () => {
    const {client,request,stored}=setup()
    let finish!: (value:any)=>void
    request.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
    const identify=(client as any).ensureWechatSession
    expect(typeof identify).toBe('function')
    const pending=identify(); const rejected=expect(pending).rejects.toThrow('AUTH_REQUIRED')
    await new Promise(resolve=>setImmediate(resolve)); await client.logout()
    finish({statusCode:200,data:{accessToken:'late',refreshToken:'late-refresh'}})
    await rejected;expect(stored()).toEqual({})
    expect(request.mock.calls.some(([value])=>value.url==='/users/me')).toBe(false)
  })
  it('failed recognition can be explicitly retried without treating a token as verified identity', async () => {
    const {client,request}=setup()
    request.mockRejectedValueOnce(new Error('offline'))
    const identify=(client as any).ensureWechatSession
    expect(typeof identify).toBe('function')
    await expect(identify()).rejects.toThrow('offline')
    await expect(identify()).resolves.toEqual({id:'openid-user'})
  })
  it('an explicit newer login wins over a delayed automatic startup login', async () => {
    const {client,request,stored}=setup()
    let finish!: (value:any)=>void
    request.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
    const pending=client.ensureWechatSession();const rejected=expect(pending).rejects.toThrow('AUTH_REQUIRED')
    await new Promise(resolve=>setImmediate(resolve))
    request.mockResolvedValueOnce({statusCode:200,data:{accessToken:'new-explicit',refreshToken:'new-refresh'}})
    await client.loginWithWeChat()
    finish({statusCode:200,data:{accessToken:'late-auto',refreshToken:'late-refresh'}})
    await rejected
    expect(stored().accessToken).toBe('new-explicit')
    expect(request.mock.calls.some(([value])=>value.url==='/users/me')).toBe(false)
  })

})

it('preserves the session on refresh rate limiting and suppresses immediate retries',async()=>{
 let state:StoredSession={accessToken:'old',refreshToken:'refresh',cacheIdentity:'scope'}
 const request=jest.fn().mockResolvedValue({statusCode:429,data:{},header:{'Retry-After':'60'}})
 const client=createSessionClient({storage:{read:async()=>({...state}),write:async value=>{state=value},clear:async()=>{state={}}},request,getCode:async()=>''})
 await expect(client.refreshSession()).rejects.toThrow('HTTP_429')
 await expect(client.apiRequest({url:'/users/me'})).rejects.toThrow('HTTP_429')
 expect(request).toHaveBeenCalledTimes(1);expect(state.refreshToken).toBe('refresh')
})
it('reuses a verified WeChat profile instead of requesting it on every page show',async()=>{
 let state:StoredSession={accessToken:'valid',refreshToken:'refresh',cacheIdentity:'scope'}
 const request=jest.fn().mockResolvedValue({statusCode:200,data:{id:'wechat-user'}})
 const client=createSessionClient({storage:{read:async()=>({...state}),write:async value=>{state=value},clear:async()=>{state={}}},request,getCode:async()=>''})
 await client.ensureWechatSession();await client.ensureWechatSession();await client.ensureWechatSession()
 expect(request).toHaveBeenCalledTimes(1)
})
