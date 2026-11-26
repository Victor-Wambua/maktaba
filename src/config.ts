import { isIsoDate, nairobiToday } from './domain/dates.ts';

export interface Config {
  port: number;
  host: string;
  dbPath: string;
  secureCookies: boolean;
  metadataMode: string;
  /** Demo override for "today". Empty in real use. */
  todayOverride: string | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 4260);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error(`PORT must be 1-65535, got "${env.PORT}"`);
  const today = (env.MAKTABA_TODAY ?? '').trim();
  if (today && !isIsoDate(today))
    throw new Error(`MAKTABA_TODAY must be YYYY-MM-DD, got "${today}"`);
  return {
    port,
    host: env.HOST ?? '127.0.0.1',
    dbPath: env.MAKTABA_DB ?? 'data/maktaba.db',
    secureCookies: env.MAKTABA_SECURE_COOKIES === '1',
    metadataMode: (env.MAKTABA_METADATA ?? 'off').trim().toLowerCase(),
    todayOverride: today || null,
  };
}

export interface Clock {
  today(): string;
  timestamp(): string;
}

export function makeClock(override: string | null): Clock {
  return {
    today: () => override ?? nairobiToday(),
    timestamp: () =>
      override ? `${override}T${new Date().toISOString().slice(11)}` : new Date().toISOString(),
  };
}
