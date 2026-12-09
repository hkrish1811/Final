export enum Role {
  COMMANDER = 'COMMANDER',
  DISPATCHER = 'DISPATCHER',
  WAREHOUSE_OPERATOR = 'WAREHOUSE_OPERATOR',
  AUDITOR = 'AUDITOR',
}

export type Permission =
  | 'dashboard:read'
  | 'order:create'
  | 'order:override'
  | 'inventory:mutate'
  | 'audit:read'
  | 'simulation:run';

export interface SessionUser {
  id: string;
  name: string;
  title: string;
  role: Role;
  district: string;
}

export const ROLE_PERMISSION_MATRIX: Record<Role, readonly Permission[]> = {
  [Role.COMMANDER]: [
    'dashboard:read',
    'order:create',
    'order:override',
    'inventory:mutate',
    'audit:read',
    'simulation:run',
  ],
  [Role.DISPATCHER]: [
    'dashboard:read',
    'order:create',
    'simulation:run',
  ],
  [Role.WAREHOUSE_OPERATOR]: [
    'dashboard:read',
    'inventory:mutate',
  ],
  [Role.AUDITOR]: [
    'dashboard:read',
    'audit:read',
  ],
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSION_MATRIX[role].includes(permission);
}
