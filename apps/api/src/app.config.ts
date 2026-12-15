import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { getTrustProxyHops, isAllowedOrigin } from './common/env';

/**
 * Every body/query goes through a DTO: unknown properties are dropped and bad
 * input is a 400, not a 500 from deep inside Prisma. Submitted values (which
 * may be passwords) are never echoed back in error payloads.
 *
 * `forbidNonWhitelisted` is deliberately off: the web forms send a few extra
 * keys (e.g. `departmentId: ''`) that are simply ignored.
 */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    transform: true,
    validationError: { target: false, value: false },
  });
}

/**
 * HTTP-level hardening shared by `main.ts` and the HTTP tests, so the tests
 * exercise exactly what production runs.
 */
export function configureApp(app: NestExpressApplication): void {
  // Behind a reverse proxy (Render) req.ip must come from X-Forwarded-For,
  // otherwise every client shares the proxy's IP and rate limits collapse.
  app.set('trust proxy', getTrustProxyHops());

  app.use(
    helmet({
      // The web app lives on another origin and embeds attachment images/videos.
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  app.enableCors({
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) =>
      callback(null, isAllowedOrigin(origin)),
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    maxAge: 600,
  });

  app.useGlobalPipes(createValidationPipe());
}
