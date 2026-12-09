import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { logger } from '../utils/logger.ts';

export class ProblemError extends Error {
  public readonly status: number;
  public readonly title: string;
  public readonly type: string;
  public readonly detail: string;
  public readonly errors?: string[];

  constructor(
    status: number,
    title: string,
    detail: string,
    opts?: { type?: string; errors?: string[] }
  ) {
    super(detail);
    this.status = status;
    this.title = title;
    this.detail = detail;
    this.type = opts?.type ?? `https://aegisgrid.local/problems/http-${status}`;
    if (opts?.errors) {
      this.errors = opts.errors;
    }
  }
}

export function attachCorrelationId(req: Request, res: Response, next: NextFunction): void {
  const existing = req.headers['x-correlation-id'];
  const correlationId =
    typeof existing === 'string' && existing.length > 0 && existing.length <= 64
      ? existing
      : `cor-${crypto.randomBytes(6).toString('hex')}`;
  req.correlationId = correlationId;
  res.setHeader('X-Correlation-Id', correlationId);
  next();
}

export function errorHandlerMiddleware(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  const correlationId = req.correlationId ?? `cor-${crypto.randomBytes(6).toString('hex')}`;

  if (err instanceof ZodError) {
    res.status(400).type('application/problem+json').json({
      type: 'https://aegisgrid.local/problems/validation-error',
      title: 'Request Validation Failed',
      status: 400,
      detail: 'One or more request parameters failed strict schema validation.',
      errors: err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`),
      correlationId,
    });
    return;
  }

  if (err instanceof ProblemError) {
    res.status(err.status).type('application/problem+json').json({
      type: err.type,
      title: err.title,
      status: err.status,
      detail: err.detail,
      ...(err.errors ? { errors: err.errors } : {}),
      correlationId,
    });
    return;
  }

  // Log internal error details strictly server-side (redacted); never leak stack trace to client
  logger.error('Unhandled server error', {
    correlationId,
    path: req.originalUrl,
    method: req.method,
    errorName: err instanceof Error ? err.name : 'UnknownError',
    errorMessage: err instanceof Error ? err.message : String(err),
  });

  res.status(500).type('application/problem+json').json({
    type: 'https://aegisgrid.local/problems/internal-server-error',
    title: 'Internal Server Error',
    status: 500,
    detail: 'An unexpected internal error occurred. Reference the correlationId with operations support.',
    correlationId,
  });
}
