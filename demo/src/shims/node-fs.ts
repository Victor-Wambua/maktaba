/** The browser has no file system; `openDb` only touches it for on-disk databases, which the demo never opens. */
export function mkdirSync(): void {
  throw new Error('No file system in the browser');
}
