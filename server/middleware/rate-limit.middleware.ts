import type { NextFunction, Request, Response } from 'express';
import { ProblemError } from './error.handler.ts';

interface BucketRecord {
  timestamps: number[];
}

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  keyGenerator?: (req: Request) => string;
}

export function createRateLimiter(options: RateLimitOptions) {
  const store = new Map<string, BucketRecord>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const rawKey = options.keyGenerator
      ? options.keyGenerator(req)
      : req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${options.keyPrefix}:${rawKey}`;

    const record = store.get(key) ?? { timestamps: [] };
    const windowStart = now - options.windowMs;
    record.timestamps = record.timestamps.filter((ts) => ts > windowStart);

    if (record.timestamps.length >= options.maxRequests) {
      const oldest = record.timestamps[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
      res.setHeader('X-RateLimit-Remaining', '0');
      next(
        new ProblemError(
          429,
          'Too Many Requests',
          `Rate limit of ${options.maxRequests} requests per ${Math.round(options.windowMs / 1000)}s exceeded`
        )
      );
      return;
    }

    record.timestamps.push(now);
    store.set(key, record);

    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.maxRequests - record.timestamps.length)));
    next();
  };
}
