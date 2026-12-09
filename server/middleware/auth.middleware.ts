import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { Role, type SessionUser } from '../../shared/types/auth.ts';
import { loadEnv } from '../config/env.ts';
import { ProblemError } from './error.handler.ts';

export const ACCESS_COOKIE_NAME = 'aegis_access_token';
export const REFRESH_COOKIE_NAME = 'aegis_refresh_token';
const ACCESS_TTL_SEC = 15 * 60; // 15 minutes
const REFRESH_TTL_SEC = 24 * 60 * 60; // 24 hours

export const PERSONA_DIRECTORY: Record<Role, SessionUser> = {
  [Role.COMMANDER]: {
    id: 'cmd-01',
    name: 'Dr. Vikramaditya Rao',
    title: 'Incident Logistics Commander',
    role: Role.COMMANDER,
    district: 'Wayanad DEOC Sector-IV',
  },
  [Role.DISPATCHER]: {
    id: 'dsp-02',
    name: 'Priya Subramanian',
    title: 'Fleet & Route Dispatcher',
    role: Role.DISPATCHER,
    district: 'Wayanad DEOC Sector-IV',
  },
  [Role.WAREHOUSE_OPERATOR]: {
    id: 'wh-03',
    name: 'Kiran Thomas',
    title: 'Regional Warehouse Coordinator',
    role: Role.WAREHOUSE_OPERATOR,
    district: 'Wayanad DEOC Sector-IV',
  },
  [Role.AUDITOR]: {
    id: 'aud-04',
    name: 'Lakshmi Menon',
    title: 'Relief Compliance Auditor',
    role: Role.AUDITOR,
    district: 'State SDMA Oversight',
  },
};

interface JwtPayload {
  sub: string;
  role: Role;
  name: string;
  title: string;
  district: string;
  typ: 'access' | 'refresh';
  jti: string;
  iat: number;
  exp: number;
}

const activeRefreshJtis = new Set<string>();

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

export function signJwt(user: SessionUser, typ: 'access' | 'refresh'): { token: string; jti: string } {
  const env = loadEnv();
  const nowSec = Math.floor(Date.now() / 1000);
  const jti = crypto.randomBytes(12).toString('hex');
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload: JwtPayload = {
    sub: user.id,
    role: user.role,
    name: user.name,
    title: user.title,
    district: user.district,
    typ,
    jti,
    iat: nowSec,
    exp: nowSec + (typ === 'access' ? ACCESS_TTL_SEC : REFRESH_TTL_SEC),
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${header}.${encodedPayload}`;
  const signature = crypto
    .createHmac('sha256', env.JWT_SECRET)
    .update(signingInput)
    .digest();
  const encodedSig = base64UrlEncode(signature);
  if (typ === 'refresh') {
    activeRefreshJtis.add(jti);
  }
  return { token: `${signingInput}.${encodedSig}`, jti };
}

export function verifyJwt(token: string, expectedType: 'access' | 'refresh'): JwtPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    if (!headerB64 || !payloadB64 || !sigB64) return null;

    const env = loadEnv();
    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedSig = base64UrlEncode(
      crypto.createHmac('sha256', env.JWT_SECRET).update(signingInput).digest()
    );

    const a = Buffer.from(sigB64);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }

    const decoded = JSON.parse(base64UrlDecode(payloadB64)) as Partial<JwtPayload>;
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      !decoded.sub ||
      !decoded.role ||
      decoded.typ !== expectedType ||
      typeof decoded.exp !== 'number' ||
      decoded.exp <= nowSec
    ) {
      return null;
    }
    if (!Object.values(Role).includes(decoded.role)) {
      return null;
    }
    return decoded as JwtPayload;
  } catch {
    return null;
  }
}

function isSecureContext(req: Request): boolean {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

export function setAuthCookies(req: Request, res: Response, user: SessionUser): void {
  const access = signJwt(user, 'access');
  const refresh = signJwt(user, 'refresh');
  const secure = isSecureContext(req);

  const cookieParts = (name: string, value: string, maxAgeSec: number, path: string): string => {
    const attrs = [
      `${name}=${value}`,
      `Path=${path}`,
      `Max-Age=${maxAgeSec}`,
      'HttpOnly',
      secure ? 'SameSite=None' : 'SameSite=Strict',
    ];
    if (secure) {
      attrs.push('Secure', 'Partitioned');
    }
    return attrs.join('; ');
  };

  res.setHeader('Set-Cookie', [
    cookieParts(ACCESS_COOKIE_NAME, access.token, ACCESS_TTL_SEC, '/'),
    cookieParts(REFRESH_COOKIE_NAME, refresh.token, REFRESH_TTL_SEC, '/api/v1/auth'),
  ]);
}

export function clearAuthCookies(req: Request, res: Response): void {
  const secure = isSecureContext(req);
  const clearPart = (name: string, path: string): string => {
    const attrs = [
      `${name}=`,
      `Path=${path}`,
      'Max-Age=0',
      'HttpOnly',
      secure ? 'SameSite=None' : 'SameSite=Strict',
    ];
    if (secure) attrs.push('Secure', 'Partitioned');
    return attrs.join('; ');
  };
  res.setHeader('Set-Cookie', [
    clearPart(ACCESS_COOKIE_NAME, '/'),
    clearPart(REFRESH_COOKIE_NAME, '/api/v1/auth'),
  ]);
}

export function rotateRefreshToken(req: Request, res: Response): SessionUser | null {
  const cookies = req.cookies as Record<string, string | undefined> | undefined;
  const refreshToken = cookies?.[REFRESH_COOKIE_NAME];
  if (!refreshToken) return null;

  const payload = verifyJwt(refreshToken, 'refresh');
  if (!payload || !activeRefreshJtis.has(payload.jti)) {
    return null;
  }

  // Rotate: invalidate used refresh JTI and mint fresh pair
  activeRefreshJtis.delete(payload.jti);
  const user: SessionUser = PERSONA_DIRECTORY[payload.role];
  setAuthCookies(req, res, user);
  return user;
}

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isAllowedOrigin(candidateUrl: string, expectedHost: string | undefined, corsOrigins: string[]): boolean {
  try {
    const parsed = new URL(candidateUrl);
    if (expectedHost && parsed.host === expectedHost) {
      return true;
    }
    return corsOrigins.includes(parsed.origin);
  } catch {
    return false;
  }
}

/**
 * Explicit CSRF defense-in-depth for state-changing API calls:
 * 1. Whenever Origin or Referer is present, it MUST match the request Host or CORS allowlist
 *    (even if X-Requested-With is supplied).
 * 2. When neither Origin nor Referer is present (e.g. non-browser clients), require X-Requested-With.
 */
export function verifyCsrfOrigin(req: Request, _res: Response, next: NextFunction): void {
  if (!STATE_CHANGING_METHODS.has(req.method)) {
    next();
    return;
  }

  const env = loadEnv();
  const host = (req.headers['x-forwarded-host'] as string | undefined) ?? req.headers.host;
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  const customHeader = req.headers['x-requested-with'];

  if (typeof origin === 'string' && origin.length > 0) {
    if (!isAllowedOrigin(origin, host, env.CORS_ORIGINS)) {
      next(new ProblemError(403, 'CSRF Origin Mismatch', 'Cross-origin state mutation rejected'));
      return;
    }
    next();
    return;
  }

  if (typeof referer === 'string' && referer.length > 0) {
    if (!isAllowedOrigin(referer, host, env.CORS_ORIGINS)) {
      next(new ProblemError(403, 'CSRF Origin Mismatch', 'Cross-origin Referer rejected'));
      return;
    }
    next();
    return;
  }

  if (!customHeader) {
    next(
      new ProblemError(
        403,
        'CSRF Protection Triggered',
        'State-changing requests require a verified same-origin header or X-Requested-With header'
      )
    );
    return;
  }

  next();
}

export function authenticateSession(req: Request, res: Response, next: NextFunction): void {
  let csrfFailed = false;
  verifyCsrfOrigin(req, res, (err?: unknown) => {
    if (err) {
      csrfFailed = true;
      next(err);
    }
  });
  if (csrfFailed) return;

  const cookies = req.cookies as Record<string, string | undefined> | undefined;
  const accessToken = cookies?.[ACCESS_COOKIE_NAME];

  if (accessToken) {
    const verified = verifyJwt(accessToken, 'access');
    if (verified) {
      req.user = {
        id: verified.sub,
        role: verified.role,
        name: verified.name,
        title: verified.title,
        district: verified.district,
      };
      next();
      return;
    }
  }

  // Attempt transparent refresh token rotation if access token expired
  const refreshed = rotateRefreshToken(req, res);
  if (refreshed) {
    req.user = refreshed;
    next();
    return;
  }

  next(new ProblemError(401, 'Authentication Required', 'Valid HttpOnly session cookie is required'));
}
