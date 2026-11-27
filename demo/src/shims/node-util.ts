/** `promisify` for node-style callback functions; the only `node:util` member Maktaba's web code needs. */
export function promisify<A extends unknown[], R>(
  fn: (...args: [...A, (err: Error | null, value: R) => void]) => void,
): (...args: A) => Promise<R> {
  return (...args: A) =>
    new Promise<R>((resolve, reject) => {
      fn(...args, (err, value) => (err ? reject(err) : resolve(value)));
    });
}
