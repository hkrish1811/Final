import 'dotenv/config';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { loadEnv } from './config/env.ts';
import { attachCorrelationId, errorHandlerMiddleware, ProblemError } from './middleware/error.handler.ts';
import { DistrictStore } from './repositories/district-store.ts';
import { createApiRouter, type ApiRateLimitOverrides } from './routes/api.routes.ts';
import { ContinuousMonitorService } from './services/continuous-monitor.service.ts';
import { logger } from './utils/logger.ts';

export interface AppInstance {
  app: Express;
  store: DistrictStore;
  monitor: ContinuousMonitorService;
}

export async function createServerApp(opts?: {
  rateLimits?: ApiRateLimitOverrides;
  skipSeed?: boolean;
}): Promise<AppInstance> {
  const env = loadEnv();
  const app = express();
  const store = new DistrictStore();
  const monitor = new ContinuousMonitorService(store, {
    intervalMs: 4000,
    progressStepPct: 1.5,
  });

  if (!opts?.skipSeed) {
    await store.seedInitialOperations();
  }

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(attachCorrelationId);

  // Global strict security headers applied to ALL Express responses (API, HTML, and static assets)
  app.use((req: Request, res: Response, next: NextFunction) => {
    const isApiRoute = req.path.startsWith('/api/');
    const csp = isApiRoute
      ? "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'"
      : env.NODE_ENV === 'development'
        ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self' blob: ws: wss:; object-src 'none'; base-uri 'self'"
        : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'";

    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  // Strict explicit CORS allowlist (wildcard '*' prohibited)
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin) {
      const host = (req.headers['x-forwarded-host'] as string | undefined) ?? req.headers.host;
      let isSameHost = false;
      try {
        if (host && new URL(origin).host === host) {
          isSameHost = true;
        }
      } catch {
        isSameHost = false;
      }

      if (isSameHost || env.CORS_ORIGINS.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, X-Requested-With, X-Correlation-Id'
        );
      }
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Response compression (skip SSE stream so events flush immediately)
  app.use(
    compression({
      filter: (req, res) => {
        if (req.path.includes('/telemetry/stream')) return false;
        return compression.filter(req, res);
      },
    })
  );

  app.use(cookieParser());
  app.use(express.json({ limit: '100kb' }));

  // Development-only convenience routes for static deployment export archives (disabled in production/test)
  if (env.NODE_ENV === 'development') {
    const exportsDir = path.resolve(process.cwd(), 'exports');
    const screenshotsDir = path.resolve(exportsDir, 'screenshots');

    app.get('/aegisgrid-netlify.zip', (_req: Request, res: Response) => {
      const zipPath = path.resolve(exportsDir, 'aegisgrid-netlify.zip');
      if (!zipPath.startsWith(exportsDir + path.sep) || !fs.existsSync(zipPath)) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="aegisgrid-netlify.zip"');
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(zipPath);
    });

    app.get('/aegisgrid-linkedin-screenshots.zip', (_req: Request, res: Response) => {
      const zipPath = path.resolve(exportsDir, 'aegisgrid-linkedin-screenshots.zip');
      if (!zipPath.startsWith(exportsDir + path.sep) || !fs.existsSync(zipPath)) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="aegisgrid-linkedin-screenshots.zip"');
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(zipPath);
    });

    app.get('/2nd-submit.zip', (_req: Request, res: Response) => {
      const zipPath = path.resolve(exportsDir, '2nd submit.zip');
      if (!zipPath.startsWith(exportsDir + path.sep) || !fs.existsSync(zipPath)) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="2nd submit.zip"');
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(zipPath);
    });

    app.get('/aegisgrid-github.zip', (_req: Request, res: Response) => {
      const zipPath = path.resolve(exportsDir, 'aegisgrid-github.zip');
      if (!zipPath.startsWith(exportsDir + path.sep) || !fs.existsSync(zipPath)) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="aegisgrid-github.zip"');
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(zipPath);
    });

    const allowedScreenshots = new Set([
      '01-command-center-short-routes.png',
      '02-weather-radar-and-reroute.png',
      '03-order-fsm-and-scenarios.png',
      '04-audit-compliance-export.png',
    ]);
    app.get('/screenshots/:file', (req: Request, res: Response) => {
      const file = String(req.params.file ?? '');
      if (!allowedScreenshots.has(file)) {
        res.status(404).end();
        return;
      }
      const imgPath = path.resolve(screenshotsDir, file);
      if (!imgPath.startsWith(screenshotsDir + path.sep) || !fs.existsSync(imgPath)) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(imgPath);
    });
  }

  // Mount API routes
  app.use('/api/v1', createApiRouter(store, opts?.rateLimits));

  // Unmatched API routes return clean RFC 7807 404
  app.use('/api', (_req: Request, _res: Response, next: NextFunction) => {
    next(new ProblemError(404, 'API Endpoint Not Found', 'The requested API resource does not exist'));
  });

  // Error handler for API routes
  app.use('/api', errorHandlerMiddleware);

  return { app, store, monitor };
}

export async function startServer(): Promise<void> {
  const env = loadEnv();
  const { app, store, monitor } = await createServerApp();
  monitor.start();

  if (env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ...(process.env.DISABLE_HMR === 'true' ? { hmr: false } : {}),
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.use(errorHandlerMiddleware);

  const server = app.listen(env.PORT, '0.0.0.0', () => {
    logger.info('AegisGrid server started', {
      port: env.PORT,
      mode: env.NODE_ENV,
    });
  });

  const gracefulShutdown = (signal: string) => {
    logger.info('Graceful shutdown initiated', { signal });
    monitor.stop();
    store.shutdown();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };

  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
}
