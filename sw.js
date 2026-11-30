// 手機主畫面 App（PWA）的 service worker
// - 頁面：一律向網路取最新版；沒有網路時顯示離線頁（不會卡在舊畫面）
// - 帶版本號（?v=）的 CSS、JS 與字型：第一次下載後存起來，下次直接用；改版時換版本號就會重新下載
// - 其他（Supabase、LINE、CDN）一律不經過這裡
// 每次改版要把 VERSION 改成和網頁的 ?v= 相同，舊的快取會在新版啟用時清掉。
var VERSION = "30";
var CACHE = "drawing-v" + VERSION;
var OFFLINE = "offline.html";

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE)
    .then(function (c) { return c.addAll([OFFLINE, "icon.svg"]); })
    .then(function () { return self.skipWaiting(); }));
});

self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf("drawing-v") === 0 && k !== CACHE; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    e.respondWith(fetch(req).catch(function () {
      return caches.match(OFFLINE, { cacheName: CACHE });
    }));
    return;
  }

  if (url.searchParams.has("v") || url.pathname.indexOf("/fonts/") !== -1) {
    e.respondWith(caches.open(CACHE).then(function (c) {
      return c.match(req).then(function (hit) {
        return hit || fetch(req).then(function (res) {
          if (res.ok) c.put(req, res.clone());
          return res;
        });
      });
    }));
  }
});
