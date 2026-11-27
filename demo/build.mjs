/**
 * Builds the static demo into demo/dist:
 *   index.html + site files   the landing page (served by the web host)
 *   sw.js                     the service worker with the real Maktaba app bundled in
 *   app/                      the app's own css, js, htmx and icon, copied from public/
 *   demo/                     seed database, SQLite WebAssembly, banner script and styles, notices
 *
 * Run from the repository root: node --disable-warning=ExperimentalWarning demo/build.mjs
 */
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, run } from '../src/db/index.ts';
import { closedReason } from '../src/domain/calendar.ts';
import { computeOverdueFine } from '../src/domain/fines.ts';
import { formatShort, addDays } from '../src/domain/dates.ts';
import { loadCalendar, loadSettings } from '../src/domain/settings.ts';
import { addDemoUsers, seedDatabase, DEMO_TODAY } from '../src/seed/seed.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'demo/dist');
const shims = join(root, 'demo/src/shims');

rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, 'demo'), { recursive: true });

// 1. The sample library, made by the repository's own seed code, saved as a SQLite file.
const seedPath = join(dist, 'demo/seed.db');
const db = openDb(':memory:');
const summary = seedDatabase(db, { today: DEMO_TODAY });
await addDemoUsers(db, DEMO_TODAY);
run(db, 'ANALYZE');

// The landing page shows one fine worked out by the repository's own function, with the sample data's own
// calendar and fine settings, so the example cannot drift from the code.
const cal = loadCalendar(db);
const policy = loadSettings(db).fine;
const DUE = '2026-10-16';
const BACK = '2026-10-21';
const fine = computeOverdueFine(cal, policy, DUE, BACK);
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const shortDay = (d) => `${WEEKDAYS[new Date(`${d}T12:00:00Z`).getUTCDay()]} ${Number(d.slice(8))}`;
const cells = [
  `<li class="due"><span class="d">${shortDay(DUE)}</span><span class="s">Due</span></li>`,
];
let late = 0;
for (let d = addDays(DUE, 1); d <= BACK; d = addDays(d, 1)) {
  const why = closedReason(cal, d);
  if (why)
    cells.push(
      `<li class="closed"><span class="d">${shortDay(d)}</span><span class="s">${why}, not counted</span></li>`,
    );
  else
    cells.push(
      `<li class="open"><span class="d">${shortDay(d)}</span><span class="s">Late day ${++late}</span></li>`,
    );
}
const strip = `<ol class="strip" aria-label="Days from the due date to the return">${cells.join('')}</ol>
          <p class="result">Returned ${shortDay(BACK)} ${formatShort(BACK).split(' ')[1]}: <strong>${fine.openDaysLate} open days late</strong>, ${policy.graceDays} grace day, ${fine.chargeableDays} charged at KES ${policy.perDayKes}: <strong>KES ${fine.amountKes}</strong>. Computed by <span class="mono">computeOverdueFine</span> in <span class="mono">src/domain/fines.ts</span> when this demo was built.</p>`;
db.exec(`VACUUM INTO '${seedPath.replaceAll("'", "''")}'`);
db.close();
console.log(
  `seed: ${summary.books} titles, ${summary.members} members, ${summary.loans} loans (${summary.overdue} overdue) -> ${(statSync(seedPath).size / 1e6).toFixed(1)} MB`,
);
const seedId = createHash('sha256').update(readFileSync(seedPath)).digest('hex').slice(0, 12);

// 2. The app's own static files. desk.js has one root-relative URL, which has to follow the demo's base path.
cpSync(join(root, 'public'), join(dist, 'app'), { recursive: true });
const deskPath = join(dist, 'app/js/desk.js');
const desk = readFileSync(deskPath, 'utf8');
const clearUrl = "'/desk/clear'";
if (!desk.includes(clearUrl))
  throw new Error('desk.js changed: update the base-path patch in demo/build.mjs');
writeFileSync(
  deskPath,
  desk.replace(
    clearUrl,
    `((document.querySelector('meta[name="demo-base"]') || {}).content || '') + '/desk/clear'`,
  ),
);

// 3. Landing page and demo assets.
const site = join(root, 'demo/site');
for (const f of ['site.css', 'landing.js', '404.html', 'favicon.svg'])
  cpSync(join(site, f), join(dist, f));
const index = readFileSync(join(site, 'index.html'), 'utf8');
if (!index.includes('<!--DATE-STRIP-->')) throw new Error('index.html lost its date strip marker');
writeFileSync(
  join(dist, 'index.html'),
  index
    .replace('<!--DATE-STRIP-->', strip)
    .replaceAll('{{BOOKS}}', String(summary.books))
    .replaceAll('{{MEMBERS}}', String(summary.members)),
);
for (const f of ['bar.js', 'bar.css']) cpSync(join(site, f), join(dist, 'demo', f));
cpSync(
  join(root, 'node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm'),
  join(dist, 'demo/sqlite3.wasm'),
);

// 4. Licence notices for what is bundled or vendored.
const pkg = (name) =>
  JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8'));
const licenceText = (name) => {
  const dir = join(root, 'node_modules', name);
  const f = readdirSync(dir).find((n) => /^licen[sc]e/i.test(n));
  return f ? readFileSync(join(dir, f), 'utf8').trim() : '';
};
const parts = [
  'Third-party software in this demo',
  '',
  'SQLite (the database engine) is in the public domain: https://sqlite.org/copyright.html',
  `@sqlite.org/sqlite-wasm ${pkg('@sqlite.org/sqlite-wasm').version}: ${pkg('@sqlite.org/sqlite-wasm').license}, https://github.com/sqlite/sqlite-wasm`,
  'htmx 2.0.11: 0BSD (public/vendor/htmx.min.js)',
];
for (const name of ['@noble/hashes', 'buffer', 'base64-js', 'ieee754']) {
  const p = pkg(name);
  parts.push('', `${name} ${p.version}: ${p.license}`, licenceText(name));
}
writeFileSync(join(dist, 'demo/NOTICES.txt'), `${parts.join('\n')}\n`);

// 5. The service worker. Its precache list is every file above, so the demo works offline after one visit.
const files = [];
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else files.push(relative(dist, full).split('\\').join('/'));
  }
})(dist);
const precache = ['', ...files.filter((f) => f !== '404.html')];
const buildId = createHash('sha256')
  .update(files.map((f) => readFileSync(join(dist, f))).join('|'))
  .update(readFileSync(join(root, 'demo/src/runtime.ts')))
  .digest('hex')
  .slice(0, 10);

const aliases = {
  'node:sqlite': 'node-sqlite.ts',
  'node:crypto': 'node-crypto.ts',
  'node:util': 'node-util.ts',
  'node:url': 'node-url.ts',
  'node:fs': 'node-fs.ts',
  'node:path': 'node-path.ts',
  fastify: 'fastify.ts',
  '@fastify/static': 'fastify-noop-plugin.ts',
  '@fastify/formbody': 'fastify-noop-plugin.ts',
  '@fastify/multipart': 'fastify-noop-plugin.ts',
};
await build({
  entryPoints: [join(root, 'demo/src/sw.ts')],
  outfile: join(dist, 'sw.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  inject: [join(shims, 'buffer-global.ts')],
  define: {
    'import.meta.url': '"file:///maktaba/src/web/app.ts"',
    __BUILD_ID__: JSON.stringify(buildId),
    __SEED_ID__: JSON.stringify(seedId),
    __PRECACHE__: JSON.stringify(precache),
  },
  plugins: [
    {
      name: 'browser-stand-ins',
      setup(b) {
        b.onResolve({ filter: /^(node:[a-z]+|fastify|@fastify\/[a-z]+)$/ }, (args) => {
          const target = aliases[args.path];
          if (!target) return { errors: [{ text: `No browser stand-in for ${args.path}` }] };
          return { path: join(shims, target) };
        });
      },
    },
  ],
  logLevel: 'info',
});
console.log(`demo built: ${files.length + 1} files, build ${buildId}, seed ${seedId}`);
