import { loadConfig, makeClock } from './config.ts';
import { openDb } from './db/index.ts';
import { SYSTEM_ACTOR } from './domain/context.ts';
import { purgeExpiredSessions } from './domain/auth.ts';
import { expireHolds } from './domain/reservations.ts';
import { metadataAdapterFor } from './metadata/adapter.ts';
import { buildApp } from './web/app.ts';

const config = loadConfig();
const db = openDb(config.dbPath);
const clock = makeClock(config.todayOverride);
const metadata = metadataAdapterFor(config.metadataMode);
const app = await buildApp({ db, config, clock, metadata });

// Housekeeping: lapse uncollected holds and drop stale sessions every ten minutes.
const sweep = () => {
  try {
    expireHolds({ db, today: clock.today(), now: clock.timestamp(), actor: SYSTEM_ACTOR });
    purgeExpiredSessions(db);
  } catch (err) {
    console.error('housekeeping failed', err);
  }
};
sweep();
const timer = setInterval(sweep, 10 * 60_000);
timer.unref();

await app.listen({ port: config.port, host: config.host });
console.log(
  `Maktaba is running at http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`,
);
if (config.todayOverride) console.log(`Demo clock: today is ${config.todayOverride}`);
if (metadata.enabled)
  console.log(
    `ISBN lookup: ${metadata.name} (sends the ISBN to a third party when you press "Look up")`,
  );

const stop = async () => {
  clearInterval(timer);
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
