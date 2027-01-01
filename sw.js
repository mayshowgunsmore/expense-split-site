/* 離線用：把網站檔案和 Firebase、Excel 元件存在手機上，沒網路也打得開。
   打開時直接用手機裡存著的那一份（訊號差也馬上開），新版在背景下載好才換：
   畫面上按「有新版，點這裡更新」就換；沒按的話，下次打開自動換（app.js 送 'skip'）。
   Google 登入和 Firestore 都不經過這裡；帳目資料由 Firebase 自己存在手機上。
   改了網站檔案一定要把 NAME 的版號加一（和 app.js 的 VERSION 一樣），不然手機會一直用舊的。 */
const NAME = 'es-1.5.2', VER = NAME.slice(3);
const FB = 'https://www.gstatic.com/firebasejs/13.5.1/';
const OWN = ['./', 'index.html', 'firebase-config.js', 'logic.js', 'excel.js', 'store.js', 'drag-sort.js', 'drag-sort.css', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'];
const LIBS = ['firebase-app-compat.js', 'firebase-auth-compat.js', 'firebase-firestore-compat.js'].map(f => FB + f);

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(NAME);
    // 加 ?v= 跳過中間各層的暫存，確定拿到這一版；app.js 的版號不對（網站還沒更新完）就先不裝，下次再試
    await Promise.all(OWN.map(async f => {
      const r = await fetch(new Request(f + '?v=' + VER, { cache: 'reload' }));
      if (!r.ok) throw new Error(f + ' ' + r.status);
      if (f === 'app.js' && !(await r.clone().text()).includes("VERSION = '" + VER + "'")) throw new Error('網站還沒更新完');
      await c.put(f, r);
    }));
    await c.addAll(LIBS);
    if (!self.registration.active) await self.skipWaiting();
  })());
});
self.addEventListener('message', e => {
  if (e.data === 'skip') return self.skipWaiting();
  if (e.data && e.data.type === 'refresh') {
    const port = e.ports && e.ports[0];
    e.waitUntil((async () => {
      try {
        const t = Date.now();
        // 全部先抓成功再統一寫入，避免中途斷網把原本能離線的快取洗壞
        const list = await Promise.all(OWN.map(async f => {
          const r = await fetch(new Request(f + '?v=' + VER + '&t=' + t, { cache: 'reload' }));
          if (!r.ok) throw new Error(f + ' ' + r.status);
          return [f, r];
        }));
        const c = await caches.open(NAME);
        await Promise.all(list.map(([f, r]) => c.put(f, r)));
        if (port) port.postMessage({ ok: true });
      } catch (err) {
        if (port) port.postMessage({ ok: false, err: String(err && err.message || err) });
      }
    })());
  }
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('es-') && k !== NAME).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET') return;
  if (u.origin === location.origin) {
    if (u.pathname.startsWith('/__/')) return; // Firebase Hosting 的登入頁，不攔
    if (u.pathname.endsWith('/version.txt')) return; // 檢查更新用：一定要問網站，不能拿手機存著的
    if (r.headers.get('X-SW-Bypass') === '1') return; // 手動更新退回路徑：繞過快取直接向網站抓
    const root = new URL('./', location).pathname, page = r.mode === 'navigate' && (u.pathname === root || u.pathname === root + 'index.html');
    e.respondWith(caches.open(NAME).then(c => c.match(page ? './' : r, { ignoreSearch: true })).then(m => m || fetch(r)));
  } else if (r.url.startsWith(FB) || u.host === 'cdn.jsdelivr.net') {
    e.respondWith(caches.match(r).then(m => m || fetch(r).then(res => { if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(NAME).then(c => c.put(r, copy)); } return res; })));
  }
});
