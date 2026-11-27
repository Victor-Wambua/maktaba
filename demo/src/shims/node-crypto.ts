/**
 * The few `node:crypto` calls in src/domain/auth.ts, backed by pure JavaScript (the audited @noble/hashes
 * package). Passwords are really hashed with scrypt (N=16384, r=8, p=1, the same defaults Node uses), so the
 * password hashes in the sample database verify exactly as they do on the server.
 */
import { Buffer } from 'buffer';
import { scrypt as nobleScrypt } from '@noble/hashes/scrypt.js';
import { sha256 } from '@noble/hashes/sha2.js';

const SCRYPT = { N: 16384, r: 8, p: 1 } as const;

// auth.ts hashes a throwaway string with scrypt when it loads. Computing that in JavaScript would delay every
// start of the demo by a few hundred milliseconds, so the one known result is kept here. A test compares it with
// Node's own scryptSync, so it cannot drift.
export const DUMMY_SCRYPT_INPUT = 'maktaba-dummy';
export const DUMMY_SCRYPT_HEX = '78cb25fca557ed554fb80b5b40111349d2747c50fca34cd407199445d7027b96';

const utf8 = (s: string | Uint8Array): Uint8Array =>
  typeof s === 'string' ? new TextEncoder().encode(s) : s;

export function createHash(algorithm: string) {
  if (algorithm !== 'sha256') throw new Error(`Unsupported hash: ${algorithm}`);
  const chunks: Uint8Array[] = [];
  const api = {
    update(data: string | Uint8Array) {
      chunks.push(utf8(data));
      return api;
    },
    digest(encoding: 'hex') {
      const all = Buffer.concat(chunks);
      const out = Buffer.from(sha256(all));
      return encoding === 'hex' ? out.toString('hex') : out;
    },
  };
  return api;
}

export function randomBytes(size: number): Buffer {
  const b = new Uint8Array(size);
  crypto.getRandomValues(b);
  return Buffer.from(b);
}

export function scryptSync(password: string, salt: Uint8Array, keylen: number): Buffer {
  const zeroSalt = salt.length === 16 && salt.every((b) => b === 0);
  if (password === DUMMY_SCRYPT_INPUT && zeroSalt && keylen === 32)
    return Buffer.from(DUMMY_SCRYPT_HEX, 'hex');
  return Buffer.from(nobleScrypt(utf8(password), salt, { ...SCRYPT, dkLen: keylen }));
}

export function scrypt(
  password: string,
  salt: Uint8Array,
  keylen: number,
  cb: (err: Error | null, key: Buffer) => void,
): void {
  // Yield first so the page can paint before the half-second of hashing starts.
  setTimeout(() => {
    try {
      cb(null, scryptSync(password, salt, keylen));
    } catch (e) {
      cb(e as Error, Buffer.alloc(0));
    }
  }, 0);
}

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) throw new RangeError('Input buffers must have the same byte length');
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] as number) ^ (b[i] as number);
  return diff === 0;
}
