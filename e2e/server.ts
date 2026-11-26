/** A throwaway Maktaba instance with a few known books and members, for the browser tests. */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, makeClock } from '../src/config.ts';
import { openDb } from '../src/db/index.ts';
import { createUser } from '../src/domain/auth.ts';
import { addCopies, createBook } from '../src/domain/catalogue.ts';
import { checkOut } from '../src/domain/circulation.ts';
import type { Ctx } from '../src/domain/context.ts';
import { createMember } from '../src/domain/members.ts';
import { DisabledMetadataAdapter } from '../src/metadata/adapter.ts';
import { installSampleCalendar } from '../src/seed/sample-calendar.ts';
import { buildApp } from '../src/web/app.ts';

const TODAY = '2026-02-02';
const db = openDb(join(mkdtempSync(join(tmpdir(), 'maktaba-e2e-')), 'e2e.db'));
installSampleCalendar(db);
for (const role of ['admin', 'librarian', 'assistant'] as const) {
  await createUser(db, TODAY, {
    username: role,
    displayName: `${role} user`,
    role,
    password: `maktaba-demo-${role}`,
  });
}
const ctx = (today: string): Ctx => ({
  db,
  today,
  now: `${today}T09:00:00.000Z`,
  actor: { id: null, username: 'seed', role: 'librarian' },
});
const c = ctx(TODAY);

// Copies get barcodes in creation order: B000001..
const safari = createBook(c, {
  title: 'Safari Tales',
  authors: 'Amina Kiprop',
  subjects: 'Fiction; Adventure',
});
addCopies(c, safari, { count: 3, location: 'F1' }); // B000001-3
const river = createBook(c, {
  title: 'River Songs',
  authors: 'Peter Njoroge',
  subjects: 'Fiction',
});
addCopies(c, river, { count: 1, location: 'F1' }); // B000004
const late = createBook(c, {
  title: 'The Late Reader',
  authors: 'Zawadi Hassan',
  subjects: 'Fiction',
});
addCopies(c, late, { count: 1, location: 'F1' }); // B000005
const physics = createBook(c, {
  title: 'Physics Made Simple',
  authors: 'Wanjiru Kamau',
  subjects: 'Physics; Science',
});
addCopies(c, physics, { count: 2, location: 'S1' }); // B000006-7

createMember(c, { name: 'Amina Wanjiru', type: 'student', className: 'Form 2 East' }); // M00001
const brian = createMember(c, { name: 'Brian Otieno', type: 'student', className: 'Form 1 West' }); // M00002
checkOut(ctx('2026-01-12'), brian, 5); // due 26 Jan: 5 open days late today -> KES 40

const config = { ...loadConfig(process.env), host: '127.0.0.1', todayOverride: TODAY };
const app = await buildApp({
  db,
  config,
  clock: makeClock(TODAY),
  metadata: new DisabledMetadataAdapter(),
});
await app.listen({ port: config.port, host: config.host });
