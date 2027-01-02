import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { corsOrigins } from '../src/common/cors-origins';
import { requestIdMiddleware } from '../src/common/request-id.middleware';

export async function createTestApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  app.set('trust proxy', 1);
  app.enableCors({ origin: corsOrigins });
  app.use(requestIdMiddleware);
  app.useBodyParser('raw', {
    type: ['image/jpeg', 'image/png', 'image/webp'],
    limit: '4mb',
  });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await app.init();
  return app;
}
