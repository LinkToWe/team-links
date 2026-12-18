// team-links Worker: хуудсыг (static assets) өгнө + утасны push мэдэгдэл (/api/push/*).
// Мэдэгдэл: ажлын өдөр 09:30 (Улаанбаатар) "Өдрийн мэдээ бэлэн". Захиалгууд KV (PUSH)-д.
// VAPID түлхүүрийг Worker өөрөө анх удаа үүсгээд KV-д хадгална (нууц үг гараар оруулах шаардлагагүй).
const MSG = 'Өнөөдрийн мэдээ бэлэн боллоо. Нээж үзнэ үү.';
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha = async s => b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))).slice(0, 32);
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

async function vapid(env) {
  let v = await env.PUSH.get('vapid', 'json');
  if (!v) {
    const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    v = { jwk: await crypto.subtle.exportKey('jwk', k.privateKey), pub: b64u(await crypto.subtle.exportKey('raw', k.publicKey)) };
    await env.PUSH.put('vapid', JSON.stringify(v));
  }
  return v;
}

// Агуулгагүй push илгээнэ (шифрлэлт хэрэггүй); мессежийг service worker /api/push/msg-ээс авна.
async function send(env, sub) {
  const v = await vapid(env), aud = new URL(sub.endpoint).origin;
  const enc = o => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const un = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud, exp: Math.floor(Date.now() / 1e3) + 43200, sub: 'https://linktome.org' });
  const key = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(un));
  const r = await fetch(sub.endpoint, { method: 'POST', headers: { Authorization: `vapid t=${un}.${b64u(sig)}, k=${v.pub}`, TTL: '14400', Urgency: 'normal', 'Content-Length': '0' } });
  if (r.status === 404 || r.status === 410) await env.PUSH.delete('s:' + await sha(sub.endpoint));
  return r.status;
}

async function api(req, env, p) {
  // Зөвхөн Cloudflare Access-ээр нэвтэрсэн хүсэлт (linktome.org)
  if (!req.headers.get('Cf-Access-Jwt-Assertion')) return J({ e: 'нэвтрээгүй' }, 403);
  if (p === 'key') return new Response((await vapid(env)).pub, { headers: { 'cache-control': 'no-store' } });
  if (p === 'msg') {
    const id = new URL(req.url).searchParams.get('id') || '';
    const t = id && await env.PUSH.get('t:' + id);
    if (t) await env.PUSH.delete('t:' + id);
    return J({ t: t || (await env.PUSH.get('m')) || MSG });
  }
  if (req.method !== 'POST') return J({ e: 'method' }, 405);
  const s = await req.json().catch(() => null);
  if (!s || typeof s.endpoint !== 'string' || !/^https:\/\//.test(s.endpoint) || s.endpoint.length > 1000) return J({ e: 'буруу' }, 400);
  const id = await sha(s.endpoint);
  if (p === 'unsub') { await env.PUSH.delete('s:' + id); return J({ ok: 1 }); }
  if (p === 'sub') {
    await env.PUSH.put('s:' + id, JSON.stringify({ endpoint: s.endpoint, at: new Date().toISOString() }));
    await env.PUSH.put('t:' + id, 'Мэдэгдэл идэвхжлээ ✅ Ажлын өдөр бүр 09:30-д мэдээ ирнэ.', { expirationTtl: 3600 });
    return J({ ok: 1, st: await send(env, s) });
  }
  return J({ e: 'алга' }, 404);
}

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname.startsWith('/api/push/')) return api(req, env, u.pathname.slice(10));
    return env.ASSETS.fetch(req);
  },
  async scheduled(ev, env, ctx) {
    await env.PUSH.put('m', MSG);
    let cur;
    do {
      const l = await env.PUSH.list({ prefix: 's:', cursor: cur });
      const subs = await Promise.all(l.keys.map(k => env.PUSH.get(k.name, 'json')));
      await Promise.all(subs.filter(Boolean).map(s => send(env, s).catch(() => 0)));
      cur = l.list_complete ? null : l.cursor;
    } while (cur);
  }
};
