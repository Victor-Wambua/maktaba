import { all, get, run, scalar, tx, type Db } from '../db/index.ts';
import { RuleError, audit, type Ctx } from './context.ts';

export type MemberType = 'student' | 'teacher' | 'community';
export const MEMBER_TYPES: MemberType[] = ['student', 'teacher', 'community'];

export interface Member {
  id: number;
  member_no: string;
  barcode: string;
  name: string;
  type: MemberType;
  class_name: string;
  phone: string;
  status: 'active' | 'suspended';
  suspended_reason: string;
  created_at: string;
}

export interface MemberInput {
  name: string;
  type: MemberType;
  className?: string;
  memberNo?: string;
  phone?: string;
}

export const MEMBER_BARCODE = /^M\d{5,}$/;

export function memberBarcode(id: number): string {
  return `M${String(id).padStart(5, '0')}`;
}

const clean = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

export function createMember(ctx: Ctx, input: MemberInput): number {
  const name = clean(input.name);
  if (!name) throw new RuleError('name_required', 'A name is required.');
  if (!MEMBER_TYPES.includes(input.type))
    throw new RuleError('type_invalid', 'Choose student, teacher or community member.');
  const phone = clean(input.phone);
  if (phone && !/^[+\d][\d\s-]{5,19}$/.test(phone))
    throw new RuleError(
      'phone_invalid',
      'Phone numbers may contain digits, spaces, dashes and a leading +.',
    );
  return tx(ctx.db, () => {
    const id = scalar(ctx.db, 'SELECT COALESCE(MAX(id), 0) + 1 FROM members');
    const barcode = memberBarcode(id);
    const memberNo = clean(input.memberNo) || barcode;
    if (get(ctx.db, 'SELECT 1 FROM members WHERE member_no = ?', memberNo)) {
      throw new RuleError('duplicate_member_no', `Member number ${memberNo} is already in use.`);
    }
    run(
      ctx.db,
      `INSERT INTO members(id, member_no, barcode, name, type, class_name, phone, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
      id,
      memberNo,
      barcode,
      name,
      input.type,
      clean(input.className),
      phone,
      ctx.today,
    );
    audit(ctx, 'member.create', 'member', id, { name, type: input.type });
    return id;
  });
}

export function updateMember(ctx: Ctx, id: number, input: MemberInput): void {
  const m = getMember(ctx.db, id);
  if (!m) throw new RuleError('not_found', 'Member not found.');
  const name = clean(input.name);
  if (!name) throw new RuleError('name_required', 'A name is required.');
  if (!MEMBER_TYPES.includes(input.type))
    throw new RuleError('type_invalid', 'Choose student, teacher or community member.');
  const memberNo = clean(input.memberNo) || m.member_no;
  const clash = get<{ id: number }>(
    ctx.db,
    'SELECT id FROM members WHERE member_no = ? AND id <> ?',
    memberNo,
    id,
  );
  if (clash)
    throw new RuleError('duplicate_member_no', `Member number ${memberNo} is already in use.`);
  run(
    ctx.db,
    'UPDATE members SET name=?, type=?, class_name=?, member_no=?, phone=? WHERE id=?',
    name,
    input.type,
    clean(input.className),
    memberNo,
    clean(input.phone),
    id,
  );
  audit(ctx, 'member.update', 'member', id, {
    name,
    type: input.type,
    className: clean(input.className),
  });
}

export function getMember(db: Db, id: number): Member | undefined {
  return get<Member>(db, 'SELECT * FROM members WHERE id = ?', id);
}

export function memberByBarcode(db: Db, code: string): Member | undefined {
  return get<Member>(db, 'SELECT * FROM members WHERE barcode = ?', code.trim().toUpperCase());
}

export function searchMembers(db: Db, q: string, limit = 25): Member[] {
  const like = `%${q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return all<Member>(
    db,
    `SELECT * FROM members
     WHERE name LIKE ? ESCAPE '\\' OR member_no LIKE ? ESCAPE '\\' OR barcode LIKE ? ESCAPE '\\' OR class_name LIKE ? ESCAPE '\\'
     ORDER BY name LIMIT ?`,
    like,
    like,
    like,
    like,
    limit,
  );
}

export function suspendMember(ctx: Ctx, id: number, reason: string): void {
  if (!reason.trim())
    throw new RuleError('reason_required', 'Say why the member is being suspended.');
  const m = getMember(ctx.db, id);
  if (!m) throw new RuleError('not_found', 'Member not found.');
  run(
    ctx.db,
    "UPDATE members SET status = 'suspended', suspended_reason = ? WHERE id = ?",
    reason.trim(),
    id,
  );
  audit(ctx, 'member.suspend', 'member', id, { reason: reason.trim() });
}

export function reinstateMember(ctx: Ctx, id: number): void {
  const m = getMember(ctx.db, id);
  if (!m) throw new RuleError('not_found', 'Member not found.');
  run(ctx.db, "UPDATE members SET status = 'active', suspended_reason = '' WHERE id = ?", id);
  audit(ctx, 'member.reinstate', 'member', id, {});
}

export function listClasses(db: Db): string[] {
  return all<{ class_name: string }>(
    db,
    "SELECT DISTINCT class_name FROM members WHERE class_name <> '' ORDER BY class_name",
  ).map((r) => r.class_name);
}

/** Finds one member from what a person typed: a card number, a member number, or an unambiguous name. */
export function resolveMember(db: Db, text: string): Member {
  const t = text.trim();
  if (!t) throw new RuleError('member_required', 'Enter a member number, card number or name.');
  const direct =
    memberByBarcode(db, t) ??
    get<Member>(db, 'SELECT * FROM members WHERE member_no = ? COLLATE NOCASE', t);
  if (direct) return direct;
  const found = searchMembers(db, t, 5);
  if (found.length === 1) return found[0] as Member;
  if (found.length === 0) throw new RuleError('member_not_found', `No member matches "${t}".`);
  throw new RuleError(
    'member_ambiguous',
    `${found.length} members match "${t}". Use the member number instead.`,
  );
}
