// オフラインでも開けるようにする最小限のサービスワーカー。
// アプリ本体は「ネット優先・失敗したら保存済みを使う」。YouTubeやGoogleへの通信には関与しない。
const CACHE = 'app-v2';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    // ページ本体は毎回サーバーに更新を確認し、更新が数分遅れて届くのを防ぐ
    fetch(e.request, e.request.mode === 'navigate' ? { cache: 'no-cache' } : undefined)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r ?? caches.match('./'))),
  );
});
