import 'reflect-metadata'
import{Module}from'@nestjs/common'
import{NestFactory}from'@nestjs/core'
import{LicenseAdminController}from'./license-admin.controller.js'
import{LicenseAdminAuth,hashAdminPassword}from'./license-admin-auth.js'
import{LicenseAdminService}from'./license-admin.service.js'
import{adminSm2}from'./license-admin-sm2.js'
afterEach(()=>vi.unstubAllEnvs())
it('protects admin writes with a signed cookie and exact origin and keeps code responses private',async()=>{
 vi.stubEnv('TASK_SPRITE_ADMIN_PASSWORD_HASH',hashAdminPassword('test-admin-password'));vi.stubEnv('TASK_SPRITE_ADMIN_SESSION_SECRET','test-secret-over-thirty-two-characters');vi.stubEnv('TASK_SPRITE_ADMIN_ORIGIN','https://example.test')
 const service={updateRemark:vi.fn(async()=>({ok:true})),generate:vi.fn(async()=>({licenses:[]})),list:vi.fn(async()=>({licenses:[],total:0})),renew:vi.fn(),setDisabled:vi.fn(),copy:vi.fn(async()=>({code:'test-only-code'})),addDevices:vi.fn(async()=>({ok:true}))}
 @Module({controllers:[LicenseAdminController],providers:[LicenseAdminAuth,{provide:LicenseAdminService,useValue:service}]})class TestModule{}
 const app=await NestFactory.create(TestModule,{logger:false});await app.listen(0,'127.0.0.1');const base=await app.getUrl()+'/task-sprite/admin'
 const call=(path:string,body?:unknown,cookie='',origin='https://example.test')=>fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',Origin:origin,Cookie:cookie},...(body===undefined?{}:{body:JSON.stringify(body)})})
 try{
  expect((await call('/licenses')).status).toBe(401)
  expect((await call('/generate',{count:1})).status).toBe(401)
  for(const path of ['/licenses/test/copy','/licenses/test/devices','/licenses/test/remark'])expect((await call(path,{})).status).toBe(401)
  expect((await call('/login',{password:'test-admin-password'})).status).toBe(401)
  expect((await call('/login',{password:'test-admin-password'},'','https://hostile.test')).status).toBe(403)
  expect((await call('/login/challenge',{},'','https://hostile.test')).status).toBe(403)
  const challenge = await call('/login/challenge', {})
  expect(challenge.status).toBe(200)
  expect(challenge.headers.get('cache-control')).toContain('no-store')
  expect(challenge.headers.get('set-cookie')).toContain('HttpOnly')
  const issued = await challenge.json() as { challenge: string; publicKey: string }
  expect(issued).toEqual({ challenge: expect.any(String), publicKey: expect.stringMatching(/^04[a-f0-9]{128}$/) })
  const binding = challenge.headers.get('set-cookie')!.split(';')[0]
  const envelope = { challenge: issued.challenge, ciphertext: adminSm2.doEncrypt(JSON.stringify({ challenge: issued.challenge, password: 'test-admin-password' }), issued.publicKey, 1) }
  expect((await call('/login',envelope)).status).toBe(401)
  const submissions = await Promise.all([call('/login',envelope,binding),call('/login',envelope,binding)])
  expect(submissions.map(result=>result.status).sort()).toEqual([200,401])
  const login=submissions.find(result=>result.status===200)!;const cookie=login.headers.getSetCookie().find(value=>value.startsWith('task_sprite_admin='))!.split(';')[0];expect(login.headers.get('set-cookie')).toContain('HttpOnly');expect(login.headers.get('set-cookie')).toContain('SameSite=Strict')
  const list=await call('/licenses',undefined,cookie);expect(list.status).toBe(200);expect(list.headers.get('cache-control')).toContain('no-store')
  expect((await call('/generate',{count:1},cookie,'')).status).toBe(403);expect((await call('/generate',{count:1},cookie)).status).toBe(200)
  expect(service.generate).toHaveBeenCalledTimes(1)
  for(const path of ['/licenses/test/copy','/licenses/test/devices','/licenses/test/remark']){expect((await call(path,{},cookie,'https://hostile.test')).status).toBe(403);const response=await call(path,{},cookie);expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toContain('no-store')}
  const page=await call('');expect(page.status).toBe(200);expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");expect(await page.text()).toContain('案间授权管理')
  const initiallyHidden=(html:string,id:string)=>{const tag=html.match(new RegExp('<[^>]+\\bid="'+id+'"[^>]*>'));expect(tag).not.toBeNull();return /\bhidden(?:\s|>|=)/.test(tag![0])}
  const initialGuest=await (await call('')).text();expect(initiallyHidden(initialGuest,'login')).toBe(false);expect(initiallyHidden(initialGuest,'console')).toBe(true)
  const initialSignedIn=await (await call('',undefined,cookie)).text();expect(initiallyHidden(initialSignedIn,'login')).toBe(true);expect(initiallyHidden(initialSignedIn,'console')).toBe(false);expect(initiallyHidden(initialSignedIn,'admin-identity')).toBe(false)
  const initialInvalid=await (await call('',undefined,'task_sprite_admin=invalid')).text();expect(initiallyHidden(initialInvalid,'login')).toBe(false);expect(initiallyHidden(initialInvalid,'console')).toBe(true)
  const logout=await call('/logout',{},cookie);expect(logout.headers.get('set-cookie')).toContain('Max-Age=0')
 }finally{await app.close()}
})
