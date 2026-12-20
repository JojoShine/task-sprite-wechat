import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { AppModule } from './app.module.js'
import { validateStartupConfig } from './common/config/app-config.js'
import { loadWebviewApps } from './modules/webview/webview.config.js'
import { webviewCorsOptions } from './modules/webview/webview-cors.js'

const LIBRARY_BINARY_UPLOAD_ROUTE = /^\/task-sprite\/library\/uploads\/[^/]+\/(content|assets\/)/

async function bootstrap(): Promise<void> {
  validateStartupConfig(process.env)
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    rawBody: true
  })
  app.useBodyParser('raw', {
    limit: '64mb',
    type: (req) => {
      const path = (req.url ?? '').split('?')[0]
      return req.method === 'PUT' && LIBRARY_BINARY_UPLOAD_ROUTE.test(path)
    }
  })
  app.useBodyParser('json', { limit: '64mb' })
  app.useBodyParser('urlencoded', { extended: true, limit: '64mb' })

  if (process.env.TRUST_PROXY === '1') app.getHttpAdapter().getInstance().set('trust proxy', 1)

  const baseCors = webviewCorsOptions(loadWebviewApps(process.env))
  app.enableCors((req: { url?: string; path?: string }, callback) => {
    const path = (req.path ?? req.url ?? '').split('?')[0]
    if (
      path.startsWith('/task-sprite/public/deliveries') ||
      path.startsWith('/task-sprite/library/preview-sandbox')
    ) {
      callback(null, {
        origin: true,
        methods: ['GET', 'HEAD', 'OPTIONS'],
        credentials: false
      })
      return
    }
    callback(null, baseCors)
  })

  await app.listen(process.env.PORT ?? 3000)
}

void bootstrap()
