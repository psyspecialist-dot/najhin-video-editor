/* Najhin service worker — app-shell caching + offline + share-target intake. Media blobs are NOT cached here (Cache API 'najhin-media' is managed by the app). */
const VERSION = 'najhin-shell-v1';
const SHELL = ['/app', '/static/app/main.js', '/static/app/main.css', '/static/favicon.svg', '/manifest.webmanifest'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('najhin-shell-') && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // Web Share Target: stash shared files, redirect to the app which reads them through launchQueue-like handoff
  if (e.request.method === 'POST' && url.pathname === '/app' && url.searchParams.has('share')) {
    e.respondWith((async () => {
      const form = await e.request.formData(); const files = form.getAll('media');
      const cache = await caches.open('najhin-share');
      await Promise.all(files.map((f, i) => cache.put(`/share/${Date.now()}-${i}-${encodeURIComponent(f.name)}`, new Response(f, { headers: { 'Content-Type': f.type } }))));
      return Response.redirect('/app?import=share', 303);
    })());
    return;
  }
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/static/demo/') || url.pathname.startsWith('/api/') || url.pathname.startsWith('/download/')) return; // network only
  // stale-while-revalidate for the shell + static assets
  e.respondWith(caches.open(VERSION).then(async c => {
    const cached = await c.match(e.request);
    const net = fetch(e.request).then(r => { if (r.ok && (url.pathname.startsWith('/static/') || url.pathname === '/app')) c.put(e.request, r.clone()); return r; }).catch(() => cached);
    return cached || net;
  }));
});
