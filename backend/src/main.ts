import 'reflect-metadata';
import * as dotenv from 'dotenv';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import { AppModule } from './app.module';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AlertService } from './common/alert.service';
import { setCronErrorNotifier } from './common/cron-lock';
import { beijingDateTimeStr } from './common/date.util';

dotenv.config({ path: '.env' });

const isProduction = process.env.NODE_ENV === 'production';

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
    bufferLogs: true,
  });

  // 安全头（Helmet）
  // 注意：styleSrc 的 'unsafe-inline' 是 Arco Design / Ant Design 系列的已知需求，
  //       scriptSrc 默认不含 'unsafe-inline'，生产环境下更严格。
  // ⚠️ 依赖约束：backend/package.json 把 fastify 精确锁在 4.28.1（与 @nestjs/platform-fastify
  //    内置的那份一致）。此前写成 ^4.28.1 会让 pnpm 装出 4.28.1 + 4.29.1 两份，
  //    @fastify/* 插件的模块增强只落在其中一份上，导致下面三处 register 必须写 `as any`。
  //    锁成单版本后类型天然对齐，请勿改回范围写法。
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        scriptSrc: isProduction ? ["'self'"] : ["'self'", "'unsafe-inline'"],
        fontSrc: ["'self'", 'data:'],
        frameSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'self'"],
      },
    },
    hsts: {
      maxAge: 31536000,
      includeSubDomains: true,
      preload: true,
    },
    frameguard: { action: 'sameorigin' },
    xssFilter: true,
    noSniff: true,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });

  await app.register(cookie);

  // multipart：通用文件上传（报销发票附件等），Fastify 4 内核解析；单文件上限 200MB
  await app.register(multipart, { limits: { fileSize: 200 * 1024 * 1024 } });

  app.enableCors({
    origin: (
      process.env.CORS_ORIGIN || 'http://localhost:4000,http://localhost:8088,http://localhost:3000'
    ).split(','),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // X-CSRF-Token 为双提交校验头，跨域场景必须放行，否则所有写请求预检失败
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-CSRF-Token'],
    maxAge: 86400,
  });

  app.setGlobalPrefix('api/v1', { exclude: ['iclock/cdata'] });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  if (!isProduction) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('雷犀管理系统 API')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const swaggerDocument = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/v1/docs', app, swaggerDocument, {
      swaggerOptions: { persistAuthorization: true },
    });
    new Logger('Swagger').log('API 文档已启用: http://localhost:4001/api/v1/docs');
  }

  // Graceful Shutdown：接收 SIGTERM/SIGINT 时优雅关闭
  app.enableShutdownHooks(['SIGTERM', 'SIGINT', 'SIGQUIT']);

  const port = Number(process.env.PORT) || 3001;
  await app.listen(port, '0.0.0.0');
  new Logger('Bootstrap').log(`服务已启动: http://localhost:${port}`);

  const alertService = app.get(AlertService);

  // 定时任务失败告警
  setCronErrorNotifier((resource, err) => {
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    return alertService.notify(
      '[雷犀系统] 定时任务执行失败',
      `- 时间：${beijingDateTimeStr(new Date())}\n- 任务：${resource}\n- 错误：${message}${stack ? `\n- 堆栈：${stack.split('\n').slice(0, 5).join(' | ')}` : ''}`,
      `cron:${resource}`,
    );
  });

  process.on('unhandledRejection', (reason: unknown) => {
    const message = reason instanceof Error ? reason.message : String(reason);
    const stack = reason instanceof Error ? reason.stack : undefined;
    new Logger('UnhandledRejection').error(stack || message);
    void alertService.notifyServerError({ message, stack }).catch(() => undefined);
  });

  process.on('uncaughtException', (err: Error) => {
    new Logger('UncaughtException').error(err.stack || err.message);
    // 先尽力发出告警（最多等 1.5s），再退出进程
    void Promise.race([
      alertService.notifyServerError({ message: err.message, stack: err.stack }),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]).finally(() => process.exit(1));
  });
}
bootstrap();
