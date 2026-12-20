import{createHash}from'node:crypto'
import{Body,Controller,Get,Header,HttpCode,Param,Post,Query,Req,Res}from'@nestjs/common'
import{LicenseAdminAuth}from'./license-admin-auth.js'
import{LicenseAdminService}from'./license-admin.service.js'
import{adminPage,adminScript}from'./license-admin.page.js'
import{adminSm2Script}from'./license-admin-sm2.js'
type Request={headers:{cookie?:string;origin?:string}}
type Response={setHeader(name:string,value:string|string[]):void;type(value:string):Response;send(value:string):void}
const scriptSources=[adminSm2Script,adminScript].map(script=>`'sha256-${createHash('sha256').update(script).digest('base64')}'`).join(' ')
@Controller('task-sprite/admin')
export class LicenseAdminController{
 constructor(private readonly auth:LicenseAdminAuth,private readonly licenses:LicenseAdminService){}
 @Header('Cache-Control','no-store') @Get() page(@Req()request:Request,@Res()response:Response){response.setHeader('Content-Security-Policy',`default-src 'self'; script-src ${scriptSources}; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);response.setHeader('X-Content-Type-Options','nosniff');response.setHeader('Cache-Control','no-store');response.type('html').send(adminPage(this.auth.authenticated(request.headers.cookie)))}
 @Header('Cache-Control','no-store') @Get('session') session(@Req()request:Request){return {authenticated:this.auth.authenticated(request.headers.cookie)}}
 @Header('Cache-Control','no-store') @Post('login/challenge') @HttpCode(200)
 loginChallenge(@Req()request:Request,@Res({passthrough:true})response:Response){
  this.auth.checkOrigin(request.headers.origin)
  const {challenge,publicKey,binding}=this.auth.createChallenge()
  response.setHeader('Set-Cookie',this.auth.challengeCookie(binding))
  return {challenge,publicKey}
 }
 @Header('Cache-Control','no-store') @Post('login') @HttpCode(200)
 login(@Req()request:Request,@Body()body:unknown,@Res({passthrough:true})response:Response){
  this.auth.checkOrigin(request.headers.origin)
  response.setHeader('Set-Cookie',this.auth.challengeCookie(''))
  const session=this.auth.login(body,request.headers.cookie)
  response.setHeader('Set-Cookie',[this.auth.challengeCookie(''),this.auth.cookie(session)])
  return {ok:true}
 }
 @Header('Cache-Control','no-store') @Post('logout')@HttpCode(200) logout(@Req()request:Request,@Res({passthrough:true})response:Response){this.auth.checkOrigin(request.headers.origin);response.setHeader('Set-Cookie',this.auth.cookie(''));return {ok:true}}
 @Header('Cache-Control','no-store') @Get('licenses') list(@Req()request:Request,@Query()query:{search?:string;status?:string;page?:string}){this.auth.require(request.headers.cookie);return this.licenses.list(query)}
 private write(request:Request){this.auth.require(request.headers.cookie);this.auth.checkOrigin(request.headers.origin)}
 @Header('Cache-Control','no-store') @Post('generate')@HttpCode(200) generate(@Req()request:Request,@Body()body:unknown){this.write(request);return this.licenses.generate(body)}
 @Header('Cache-Control','no-store') @Post('licenses/:id/renew')@HttpCode(200) renew(@Req()request:Request,@Param('id')id:string,@Body()body:unknown){this.write(request);return this.licenses.renew(id,body)}
 @Header('Cache-Control','no-store') @Post('licenses/:id/disabled')@HttpCode(200) disabled(@Req()request:Request,@Param('id')id:string,@Body()body:unknown){this.write(request);return this.licenses.setDisabled(id,body)}
 @Header('Cache-Control','no-store') @Post('licenses/:id/copy')@HttpCode(200) copy(@Req()request:Request,@Param('id')id:string){this.write(request);return this.licenses.copy(id)}
 @Header('Cache-Control','no-store') @Post('licenses/:id/devices')@HttpCode(200) addDevices(@Req()request:Request,@Param('id')id:string,@Body()body:unknown){this.write(request);return this.licenses.addDevices(id,body)}

 @Header('Cache-Control','no-store') @Post('licenses/:id/remark')@HttpCode(200) remark(@Req()request:Request,@Param('id')id:string,@Body()body:unknown){this.write(request);return this.licenses.updateRemark(id,body)}

}
