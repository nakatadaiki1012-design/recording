// Hibiki のオフライン用。アプリ本体を端末に保存しておき、電波がなくても開けるようにする
const CACHE = 'hibiki-v10';
const FILES = ['./', './index.html', './app.css', './app.js', './vendor/lame.min.js', './mp3-worker.js', './lib/zip.js', './lib/dsp.js', './lib/recorder.js', './lib/recipe.js', './samples/recipe-sample.json', './manifest.json', './icon.svg', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// ネットにつながるときは最新版を取りに行き、だめなら保存しておいた版を使う
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('./index.html')))
  );
});
