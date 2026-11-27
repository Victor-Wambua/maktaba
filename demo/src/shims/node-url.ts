/** Only used to locate the static folder, which the demo's router does not read from disk. */
export function fileURLToPath(url: string | URL): string {
  return new URL(url).pathname;
}
