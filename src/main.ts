import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import helmet from 'helmet';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get(ConfigService);
  // Number of reverse proxies in front of this process (production: Cloudflare
  // tunnel and nginx-proxy). Without it `req.ip` is the proxy's address, so
  // every per-IP rate limit would be shared by all users. Leave 0 when exposed
  // directly: a client could otherwise forge X-Forwarded-For to dodge limits.
  app.set('trust proxy', Number(config.get('TRUST_PROXY', 0)));
  // The API serves JSON and downloads, never HTML, so the CSP can be fully
  // closed. Cross-origin resource policy stays open because the browser app
  // on another origin loads company logos and downloads from here.
  app.use(
    helmet({
      contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  // Access tokens travel via the Authorization header, not a cookie, so
  // `credentials: true` isn't needed here — but the origin allowlist still
  // matters once a real frontend exists (default covers local dev only).
  app.enableCors({ origin: config.get<string>('FRONTEND_ORIGIN', 'http://localhost:3000') });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(process.env.PORT ?? 3001);
}
bootstrap();
