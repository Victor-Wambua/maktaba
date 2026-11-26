/** Create a staff account: npm run user:add -- --username wanjiku --name "Wanjiku Kamau" --role librarian --password '...' */
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db/index.ts';
import { createUser } from '../src/domain/auth.ts';
import { nairobiToday } from '../src/domain/dates.ts';

const { values } = parseArgs({
  options: {
    username: { type: 'string' },
    name: { type: 'string' },
    role: { type: 'string' },
    password: { type: 'string' },
  },
});
if (!values.username || !values.name || !values.role || !values.password) {
  console.error(
    'Usage: npm run user:add -- --username <u> --name "<Display name>" --role <admin|librarian|assistant> --password <pw>',
  );
  process.exit(2);
}
const db = openDb(loadConfig().dbPath);
try {
  await createUser(db, nairobiToday(), {
    username: values.username,
    displayName: values.name,
    role: values.role,
    password: values.password,
  });
  console.log(`Created ${values.role} "${values.username}".`);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
