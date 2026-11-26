import type { Db } from '../db/index.ts';
import { run } from '../db/index.ts';

export type Role = 'admin' | 'librarian' | 'assistant';

export interface Actor {
  id: number | null;
  username: string;
  role: Role;
}

/** Everything a domain operation needs: the database, "today" for business rules, and who is acting. */
export interface Ctx {
  db: Db;
  /** Business date (YYYY-MM-DD) used for due dates and fines. */
  today: string;
  /** Wall-clock ISO timestamp for the audit trail. */
  now: string;
  actor: Actor;
}

/** A rule was broken (not a bug). `code` is stable so callers and tests can switch on it. */
export class RuleError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'RuleError';
    this.code = code;
  }
}

export function audit(
  ctx: Ctx,
  action: string,
  entity: string,
  entityId: number | null,
  detail: Record<string, unknown> = {},
): void {
  run(
    ctx.db,
    `INSERT INTO audit_log(at, business_date, user_id, username, action, entity, entity_id, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ctx.now,
    ctx.today,
    ctx.actor.id,
    ctx.actor.username,
    action,
    entity,
    entityId,
    JSON.stringify(detail),
  );
}

export const SYSTEM_ACTOR: Actor = { id: null, username: 'system', role: 'admin' };
