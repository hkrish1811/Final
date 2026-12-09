import type { NextFunction, Request, Response } from 'express';
import type { Role } from '../../shared/types/auth.ts';
import type { AuditRepository } from '../repositories/audit.repo.ts';
import { ProblemError } from './error.handler.ts';

export function requireRole(allowedRoles: readonly Role[], auditRepo?: AuditRepository) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const user = req.user;
    if (!user) {
      next(new ProblemError(401, 'Authentication Required', 'Missing authenticated session context'));
      return;
    }

    if (!allowedRoles.includes(user.role)) {
      if (auditRepo) {
        auditRepo.append({
          correlationId: req.correlationId ?? 'unknown',
          actorId: user.id,
          role: user.role,
          action: 'RBAC_ACCESS_DENIED',
          resourceId: req.originalUrl,
          previousState: 'AUTHORIZED_REQUEST',
          nextState: 'FORBIDDEN_403',
          summary: `Role ${user.role} denied access to ${req.method} ${req.originalUrl}; required [${allowedRoles.join(', ')}]`,
        });
      }
      next(
        new ProblemError(
          403,
          'Insufficient Role Permissions',
          `Role ${user.role} is not permitted to perform this operation`
        )
      );
      return;
    }

    next();
  };
}
