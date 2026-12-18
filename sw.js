// Утасны апп (PWA): хуудсыг үргэлж сүлжээнээс авна; сүлжээ тасарвал сүүлд нээсэн хуудсыг харуулна.
// Өгөгдөл (json) кэшлэхгүй. Cloudflare Access-ийн нэвтрэх хуудсыг (redirect) кэшлэхгүй.
const C = 'v2-shell-2';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok && r.type === 'basic' && !r.redirected) { const c = r.clone(); caches.open(C).then(x => x.put(e.request, c)); }
    return r;
  }).catch(() => caches.match(e.request).then(r => r || new Response(
    '<meta charset="utf-8"><p style="font:16px Arial;padding:24px">Интернэт холболт алга. Дахин оролдоно уу.</p>',
    {headers: {'Content-Type': 'text/html; charset=utf-8'}}))));
});

// Push мэдэгдэл: агуулгагүй ирнэ, текстийг серверээс авна (алдаа гарвал энгийн текст).
const sid = async () => { const s = await self.registration.pushManager.getSubscription(); if (!s) return '';
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s.endpoint));
  return btoa(String.fromCharCode(...new Uint8Array(h))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '').slice(0, 32); };
self.addEventListener('push', e => e.waitUntil((async () => {
  let t = 'Өнөөдрийн мэдээ бэлэн боллоо. Нээж үзнэ үү.';
  try { const r = await fetch('/api/push/msg?id=' + await sid(), {credentials: 'include', cache: 'no-store'}); if (r.ok) t = (await r.json()).t || t; } catch (_) {}
  await self.registration.showNotification('Мэдээлэл', {body: t, icon: 'icon-192.png', badge: 'icon-192.png', tag: 'medee', renotify: true});
})()));
self.addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil((async () => {
  const w = await clients.matchAll({type: 'window', includeUncontrolled: true});
  if (w[0]) return w[0].focus(); return clients.openWindow('./');
})()); });
