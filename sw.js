/* Drum Chart Hero PC service worker: offline app shell (only clears its own dhpc-* caches, so it can share a site with the phone version) */
const VERSION = 'dhpc-v6';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'icons/apple-touch-icon.png', 'img/library-bg.jpg',
  'js/midi.js', 'js/chart.js', 'js/audio.js', 'js/renderer.js', 'js/mp4mux.js', 'js/exporter.js',
  'js/rb3.js', 'js/beats.js', 'js/library.js', 'js/importer.js', 'js/app.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('dhpc-') && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      const fd = await e.request.formData();
      const c = await caches.open('dh-share');
      let i = 0;
      for (const f of fd.getAll('files')) {
        if (!f || typeof f === 'string') continue;
        await c.put(new Request(`./shared/${Date.now()}-${i++}`), new Response(f, { headers: { 'x-name': encodeURIComponent(f.name || 'shared') } }));
      }
      return Response.redirect('./?shared=1', 303);
    })());
    return;
  }
  if (e.request.method !== 'GET') return;
  if (/fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) {
    e.respondWith(caches.open('dh-fonts').then(async (c) => (await c.match(e.request)) || fetch(e.request).then((r) => { c.put(e.request, r.clone()); return r; })));
    return;
  }
  if (url.origin !== location.origin) return;
  // stale-while-revalidate: instant + offline, picks up updates on next launch
  e.respondWith(caches.open(VERSION).then(async (c) => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
