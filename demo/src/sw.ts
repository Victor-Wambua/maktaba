/// <reference lib="webworker" />
/**
 * Service worker for the static demo. It answers every request under <scope>/app/ with the real Maktaba app
 * (see runtime.ts) and serves the demo's static files from a cache, so after one visit it also works offline.
 */
import { Runtime } from './runtime.ts';

declare const self: ServiceWorkerGlobalScope;
declare const __BUILD_ID__: string;
declare const __SEED_ID__: string;
declare const __PRECACHE__: string[];

const SCOPE = new URL(self.registration.scope).pathname; // for example /maktaba/
const APP_BASE = `${SCOPE}app`;
const CACHE = `maktaba-demo-${__BUILD_ID__}`;

const isStatic = (rel: string) =>
  rel.startsWith('/css/') ||
  rel.startsWith('/js/') ||
  rel.startsWith('/vendor/') ||
  rel === '/favicon.svg';

async function loadAsset(name: string): Promise<ArrayBuffer> {
  const url = `${SCOPE}demo/${name}`;
  const hit = await caches.match(url);
  if (hit) return hit.arrayBuffer();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${name}`);
  return res.arrayBuffer();
}

let runtime: Promise<Runtime> | null = null;
function getRuntime(): Promise<Runtime> {
  runtime ??= Runtime.start({
    base: APP_BASE,
    assets: `${SCOPE}demo`,
    site: SCOPE,
    seedId: __SEED_ID__,
    loadAsset,
  }).catch((err) => {
    runtime = null; // try again on the next request
    throw err;
  });
  return runtime;
}

async function cacheFirst(request: Request): Promise<Response> {
  const hit = await caches.match(request, { ignoreSearch: true });
  if (hit) return hit;
  return fetch(request);
}

function failurePage(err: unknown): Response {
  const message = err instanceof Error ? err.message : String(err);
  const body = `<!doctype html><meta charset="utf-8"><title>Demo could not start</title><body style="font:16px system-ui;max-width:40rem;margin:3rem auto;padding:0 1rem"><h1>The demo could not start</h1><p>${message.replace(/[<&]/g, '')}</p><p>Reload the page. If it keeps happening, clear this site's data in your browser settings and try again.</p></body>`;
  return new Response(body, {
    status: 500,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(__PRECACHE__.map((p) => `${SCOPE}${p}`));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith('maktaba-demo-') && key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE)) return;
  const inApp = url.pathname === APP_BASE || url.pathname.startsWith(`${APP_BASE}/`);
  if (inApp) {
    const rel = url.pathname.slice(APP_BASE.length) || '/';
    if (isStatic(rel)) {
      if (event.request.method === 'GET') event.respondWith(cacheFirst(event.request));
      return;
    }
    event.respondWith(
      (async () => {
        try {
          const rt = await getRuntime();
          const { response, changed } = await rt.respond(event.request, rel + url.search);
          if (changed) event.waitUntil(rt.saveSoon());
          return response;
        } catch (err) {
          console.error(err);
          return failurePage(err);
        }
      })(),
    );
    return;
  }
  if (event.request.method === 'GET') event.respondWith(cacheFirst(event.request));
});
