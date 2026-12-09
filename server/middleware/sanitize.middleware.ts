import type { NextFunction, Request, Response } from 'express';

const SCRIPT_BLOCK_PATTERN = /<script\b[^>]*>[\s\S]*?<\/script\s*>/gi;
const STYLE_BLOCK_PATTERN = /<style\b[^>]*>[\s\S]*?<\/style\s*>/gi;
const HTML_TAG_PATTERN = /<\/?[a-z][^>]*>?/gi;
const EVENT_HANDLER_PATTERN = /\bon[a-z]{2,20}\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const DANGEROUS_URI_PATTERN =
  /(?:j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t|v\s*b\s*s\s*c\s*r\s*i\s*p\s*t)\s*:|data\s*:\s*(?:text\/html|application\/javascript|image\/svg\+xml)/gi;

const MAX_SANITIZE_PASSES = 6;

function stripControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    const isAllowedWhitespace = code === 9 || code === 10 || code === 13;
    const isControl = (code < 32 && !isAllowedWhitespace) || code === 127;
    if (!isControl) {
      out += input[i];
    }
  }
  return out;
}

/**
 * Iteratively strips nested/obfuscated HTML tags, script/style blocks,
 * inline DOM event handlers, dangerous URI schemes, and control characters.
 */
export function sanitizeString(raw: string): string {
  let current = stripControlChars(raw.normalize('NFKC'));

  for (let pass = 0; pass < MAX_SANITIZE_PASSES; pass += 1) {
    const next = current
      .replace(SCRIPT_BLOCK_PATTERN, '')
      .replace(STYLE_BLOCK_PATTERN, '')
      .replace(HTML_TAG_PATTERN, '')
      .replace(EVENT_HANDLER_PATTERN, '')
      .replace(DANGEROUS_URI_PATTERN, '');

    if (next === current) {
      break;
    }
    current = next;
  }

  return current.replace(/[<>]/g, '').trim();
}

export function sanitizeDeep<T>(value: T): T {
  if (typeof value === 'string') {
    return sanitizeString(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDeep(item)) as T;
  }
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      // Guard against prototype pollution keys
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      result[key] = sanitizeDeep(entry);
    }
    return result as T;
  }
  return value;
}

export function sanitizeRequestMiddleware(req: Request, _res: Response, next: NextFunction): void {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeDeep(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    for (const [k, v] of Object.entries(req.query)) {
      if (typeof v === 'string') {
        (req.query as Record<string, unknown>)[k] = sanitizeString(v);
      }
    }
  }
  next();
}
