// myImage v0.3.0 minimal offline cache
const C='myimage-v0.3.0';
const ASSETS=['./','index.html','styles.css','app.core.js','dng-raw.js','converter.js','storage.js','export-import.js','settings.js','manifest.webmanifest','brand/app-icon.svg','brand/app-icon-mono.svg','brand/wordmark.svg'];
self.addEventListener('install',e=>e.waitUntil(caches.open(C).then(c=>c.addAll(ASSETS))));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==C).map(k=>caches.delete(k))))));
self.addEventListener('fetch',e=>e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request))));
