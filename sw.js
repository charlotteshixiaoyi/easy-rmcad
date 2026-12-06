const root = self.registration.scope;
const cachePrefix = `ems-dispatch-app:${root}:`;
const cacheName = `${cachePrefix}v62`;
const home = new URL('index.html', root).href;
const assets = [
    'appearance.js?v=28', 'board.css?v=36', 'board.js?v=39', 'vendor/yjs.js?v=1', 'note-crdt.js?v=1', 'shared-fields.js?v=1', 'wheelchair-model.js?v=1', 'wheelchair-dispatch.js?v=2', 'dispatch-core.js?v=12', 'offline-store.js?v=1', 'sync-engine.js?v=5', 'live-board.js?v=1', 'workspace.js?v=30', 'workspace.css?v=29', 'dispatch.svg', 'manifest.webmanifest', 'dispatch-192.png', 'dispatch-512.png'
].map(path => new URL(path, root).href);

self.addEventListener('install', event => {
    event.waitUntil((async () => {
        const cache = await caches.open(cacheName);
        await cache.addAll([home, ...assets].map(url => new Request(url, { cache: 'reload', redirect: 'error' })));
    })());
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName).map(key => caches.delete(key)));
        await self.clients.claim();
    })());
});

self.addEventListener('fetch', event => {
    const request = event.request;
    if (request.method !== 'GET') return;
    if (request.mode === 'navigate' && [new URL(root).pathname, new URL(home).pathname].includes(new URL(request.url).pathname)) {
        event.respondWith(fetch(request).then(response => { if (!response.ok) throw Error('App unavailable'); return response; }).catch(async () => {
            const cache = await caches.open(cacheName);
            return await cache.match(home) || Response.error();
        }));
    } else if (assets.includes(request.url)) {
        event.respondWith((async () => {
            const cache = await caches.open(cacheName);
            return await cache.match(request) || fetch(request);
        })());
    }
});
