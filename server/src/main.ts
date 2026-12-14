import { NestFactory, Reflector } from '@nestjs/core'
import { ClassSerializerInterceptor, ValidationPipe, VersioningType } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger'
import { Logger } from 'nestjs-pino'
import helmet from 'helmet'
import cookieParser from 'cookie-parser'

import { AppModule } from './app.module'
import { parseTrustProxy } from './common/trust-proxy'
import { corsOriginCallback } from './common/cors-origins'
import { registerExceptionFilters } from './common/filters/register-filters'
import { ErrorAlertsService } from './modules/monitoring/error-alerts.service'
import { installProcessHandlers } from './modules/monitoring/process-handlers'
import { TransformInterceptor } from './common/interceptors/transform.interceptor'

/**
 * Bootstrap NestJS-приложения.
 * Здесь — глобальная инфраструктура: безопасность, CORS, валидация,
 * фильтры/интерсепторы, версия API, Swagger.
 */
async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true })
  const config = app.get(ConfigService)

  // Логи через nestjs-pino — JSON в stdout, удобно для Loki/Datadog.
  app.useLogger(app.get(Logger))

  // За прокси (Railway) настоящий адрес клиента приходит в X-Forwarded-For. Без этого req.ip у всех — адрес
  // прокси, и лимит запросов (throttler) считает всех пользователей одним. TRUST_PROXY: число прокси (по умолчанию 1).
  app.getHttpAdapter().getInstance().set('trust proxy', parseTrustProxy(config.get<string>('TRUST_PROXY')))

  // Безопасность HTTP-заголовков
  app.use(helmet())
  app.use(cookieParser())
  // CORS: только точные адреса (CORS_ORIGIN, APP_URL, tahlilgar.cyou). Шаблоны вроде *.github.io или
  // *.pages.dev не принимаем: на них любой заводит бесплатную страницу и забирает вход у пользователя.
  // Чужой адрес просто не получает разрешения (без ошибки 500).
  app.enableCors({
    origin: corsOriginCallback,
    credentials: true,
  })

  // Версионирование: /api/v1/...
  app.setGlobalPrefix('api')
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' })

  // Валидация DTO. whitelist гарантирует, что неизвестные поля отрежутся.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  )

  // Глобальные фильтры исключений. Серьёзные ошибки (5xx, поломки базы, необработанные исключения)
  // уходят в письма владельцу — см. ALERT_EMAIL.
  const alerts = app.get(ErrorAlertsService)
  registerExceptionFilters(app, alerts)
  installProcessHandlers(alerts)

  // Глобальные интерсепторы
  app.useGlobalInterceptors(
    new ClassSerializerInterceptor(app.get(Reflector)),
    new TransformInterceptor(),
  )

  // Swagger (только не в проде, либо за basic auth)
  if (config.get<string>('env') !== 'production') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Мактаби ман API')
      .setDescription('Backend API детского сада')
      .setVersion('1.0')
      .addBearerAuth()
      .build()
    const doc = SwaggerModule.createDocument(app, swaggerConfig)
    SwaggerModule.setup('api/docs', app, doc, {
      swaggerOptions: { persistAuthorization: true },
    })
  }

  app.enableShutdownHooks()

  const port = config.get<number>('port')!
  await app.listen(port)
  // eslint-disable-next-line no-console
  console.log(`✓ Мактаби ман API: http://localhost:${port}/api/v1`)
}

bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Bootstrap failed', err)
  process.exit(1)
})
