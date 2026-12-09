import type { SessionUser } from '../../shared/types/auth.ts';

declare global {
  namespace Express {
    interface Request {
      user?: SessionUser;
      correlationId?: string;
    }
  }
}

export {};
