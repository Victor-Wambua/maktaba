import type { Role } from './context.ts';

export type Permission =
  | 'desk.use'
  | 'catalogue.view'
  | 'catalogue.edit'
  | 'catalogue.import'
  | 'members.view'
  | 'members.edit'
  | 'members.suspend'
  | 'reservations.manage'
  | 'fines.view'
  | 'fines.collect'
  | 'fines.waive'
  | 'fines.writeoff'
  | 'lost.mark'
  | 'reports.view'
  | 'inventory.run'
  | 'settings.edit'
  | 'users.manage'
  | 'audit.view';

const ASSISTANT: Permission[] = [
  'desk.use',
  'catalogue.view',
  'members.view',
  'reservations.manage',
  'fines.view',
  'fines.collect',
];

const LIBRARIAN: Permission[] = [
  ...ASSISTANT,
  'catalogue.edit',
  'catalogue.import',
  'members.edit',
  'members.suspend',
  'fines.waive',
  'lost.mark',
  'reports.view',
  'inventory.run',
];

const ADMIN: Permission[] = [
  ...LIBRARIAN,
  'fines.writeoff',
  'settings.edit',
  'users.manage',
  'audit.view',
];

const MATRIX: Record<Role, ReadonlySet<Permission>> = {
  assistant: new Set(ASSISTANT),
  librarian: new Set(LIBRARIAN),
  admin: new Set(ADMIN),
};

export function can(role: Role, permission: Permission): boolean {
  return MATRIX[role].has(permission);
}

export const ROLES: Role[] = ['admin', 'librarian', 'assistant'];

export function isRole(v: string): v is Role {
  return (ROLES as string[]).includes(v);
}

export class PermissionError extends Error {
  readonly code = 'forbidden';
  constructor(permission: Permission) {
    super(`Your role is not allowed to do this (${permission}).`);
    this.name = 'PermissionError';
  }
}

/** Defence in depth: the sensitive domain operations check the role themselves, not just the route. */
export function assertCan(role: Role, permission: Permission): void {
  if (!can(role, permission)) throw new PermissionError(permission);
}
