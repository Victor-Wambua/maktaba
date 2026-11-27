/** Serves demo/dist under /maktaba/ (the path GitHub Pages uses) for local checks and tests. */
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = resolve(dirname(fileURLToPath(import.meta.url)), 'dist');
const port = Number(process.env.PORT ?? 8981);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.db': 'application/octet-stream',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/healthz') return void res.writeHead(200).end('ok');
  if (!url.pathname.startsWith('/maktaba/')) {
    return void res
      .writeHead(url.pathname === '/maktaba' ? 301 : 404, { location: '/maktaba/' })
      .end();
  }
  let rel = normalize(decodeURIComponent(url.pathname.slice('/maktaba/'.length)));
  if (rel === '.' || rel.endsWith('/')) rel = join(rel, 'index.html');
  const file = join(dist, rel);
  if (!file.startsWith(dist) || !existsSync(file) || !statSync(file).isFile()) {
    // Like GitHub Pages: a missing path answers 404 with the site's own 404.html.
    res.writeHead(404, { 'content-type': types['.html'] });
    return void createReadStream(join(dist, '404.html')).pipe(res);
  }
  res.writeHead(200, {
    'content-type': types[extname(file)] ?? 'application/octet-stream',
    'cache-control': 'no-cache',
  });
  createReadStream(file).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`demo at http://127.0.0.1:${port}/maktaba/`));
