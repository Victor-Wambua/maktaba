/** Makes `Buffer` available as a global to the unmodified source, which uses it in auth and CSV import. */
import { Buffer } from 'buffer';

// The browser build of Buffer predates the "base64url" encoding that session tokens use.
const toString = Buffer.prototype.toString;
Buffer.prototype.toString = function (
  this: Buffer,
  encoding?: string,
  start?: number,
  end?: number,
) {
  if (encoding === 'base64url')
    return toString
      .call(this, 'base64', start, end)
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return toString.call(this, encoding as BufferEncoding, start, end);
} as typeof Buffer.prototype.toString;

export { Buffer };
