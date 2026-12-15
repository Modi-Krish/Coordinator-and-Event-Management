import * as dotenv from 'dotenv';
import * as path from 'path';

// Pre-load environment variables from all possible locations
dotenv.config();
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { configureApp } from './app.config';
import { AppModule } from './app.module';
import { validateEnvironment } from './common/env';

// Polyfill BigInt serialization for Prisma BigInt fields
(BigInt.prototype as any).toJSON = function () {
  return Number(this);
};

async function bootstrap() {
  const logger = new Logger('Bootstrap');

  // Fail fast, and say exactly which variable (by name) is missing.
  for (const warning of validateEnvironment()) logger.warn(warning);

  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  // trust proxy, helmet, the CORS allow-list and the global ValidationPipe.
  configureApp(app);

  // Let in-flight requests finish and Prisma disconnect on SIGTERM (deploys).
  app.enableShutdownHooks();

  const port = process.env.PORT ?? 3001;
  await app.listen(port);
  logger.log(`API listening on port ${port}`);
}

bootstrap().catch((err: unknown) => {
  // Names of missing configuration, or the startup error — never secret values.
  new Logger('Bootstrap').error(
    `Fatal startup error: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
});
