import { z } from 'zod';
import { Role } from '../types/auth.ts';

export const SwitchRoleSchema = z
  .object({
    role: z.nativeEnum(Role),
  })
  .strict();
