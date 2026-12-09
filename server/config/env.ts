import crypto from 'node:crypto';
import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  GEMINI_API_KEY: z.string().optional(),
  JWT_SECRET: z.string().min(32).optional(),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  APP_URL: z.string().optional(),
});

export interface ServerEnv {
  NODE_ENV: 'development' | 'production' | 'test';
  PORT: number;
  GEMINI_API_KEY: string | undefined;
  JWT_SECRET: string;
  CORS_ORIGINS: string[];
}

let cachedEnv: ServerEnv | null = null;
const ephemeralJwtSecret = crypto.randomBytes(32).toString('hex');

export function loadEnv(): ServerEnv {
  if (cachedEnv) return cachedEnv;

  const parsed = EnvSchema.safeParse({
    NODE_ENV: process.env.NODE_ENV ?? 'development',
    PORT: process.env.PORT ?? 3000,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    JWT_SECRET:
      process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 32
        ? process.env.JWT_SECRET
        : undefined,
    CORS_ORIGIN: process.env.CORS_ORIGIN ?? 'http://localhost:3000',
    APP_URL: process.env.APP_URL,
  });

  if (!parsed.success) {
    throw new Error(
      `Invalid environment configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`
    );
  }

  const originList = parsed.data.CORS_ORIGIN.split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0 && o !== '*');

  if (parsed.data.APP_URL && !originList.includes(parsed.data.APP_URL)) {
    originList.push(parsed.data.APP_URL);
  }

  cachedEnv = {
    NODE_ENV: parsed.data.NODE_ENV,
    PORT: parsed.data.PORT,
    GEMINI_API_KEY: parsed.data.GEMINI_API_KEY,
    JWT_SECRET: parsed.data.JWT_SECRET ?? ephemeralJwtSecret,
    CORS_ORIGINS: originList,
  };

  return cachedEnv;
}
