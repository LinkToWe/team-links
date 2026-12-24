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

// ======================= Байцаагчийн ХБГ (D1: HBG) =======================
// Python (ажлын PC) өдөр бүр ААН × татварын төрлийн жагсаалтыг /api/hbg/upload руу илгээнэ (X-HBG-Key = нууц HBG_KEY).
// Байцаагч зөвхөн ТӨЛӨВ, огноо тавина (тоо бичихгүй). ААН-ийн нэр (nm) зөвхөн эрхтэй хүнд харагдана (Bayanaa 12-23).
// Эрх: b = өөрийн ААН, t = өөрийн тасаг, u/a = бүгд (a = бүх мөрөнд тэмдэг тавьж чадна).
const P_ST = { holbo: 0.5, amla: 0.8, bolomj: 0.05 };   // төлөвийн магадлал (эхлэл; сар бүр бодитоор тохируулна)
const ST_OK = new Set(['', 'holbo', 'amla', 'bolomj']);
const WIN = 5;                                           // амласан огноо + 5 хоног доторх төлөлт = "ярьж оруулсан"
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users(email TEXT PRIMARY KEY, name TEXT, tasag TEXT, role TEXT)`,
  `CREATE TABLE IF NOT EXISTS items(ym TEXT, k TEXT, rd TEXT, nm TEXT, code TEXT, torol TEXT, tosov TEXT, b TEXT, tasag TEXT, seg TEXT, kind TEXT, nas TEXT, base REAL, bal REAL, p REAL, zalr REAL, isnew INTEGER, pays TEXT, PRIMARY KEY(ym,k))`,
  `CREATE TABLE IF NOT EXISTS marks(ym TEXT, k TEXT, st TEXT, pdate TEXT, note TEXT, first_at TEXT, at TEXT, by TEXT, PRIMARY KEY(ym,k))`,
  `CREATE TABLE IF NOT EXISTS marks_log(ym TEXT, k TEXT, st TEXT, pdate TEXT, note TEXT, at TEXT, by TEXT)`,
  `CREATE TABLE IF NOT EXISTS daily(ym TEXT, d TEXT, b TEXT, n INTEGER, marked INTEGER, exp REAL, paid REAL, talk REAL, self REAL, PRIMARY KEY(ym,d,b))`,
  `CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, v TEXT)`,
  // Байцаагчийн оруулсан боломж (амлалт): РД хайж, төрөл бүрт дүн, амласан дуусах огноо. Төлөлтийг Python TAIS-аас хавсаргана.
  `CREATE TABLE IF NOT EXISTS manual(ym TEXT, k TEXT, rd TEXT, nm TEXT, code TEXT, torol TEXT, tosov TEXT, amt REAL, pdate TEXT, b TEXT, tasag TEXT, by TEXT, at TEXT, pays TEXT, note TEXT, PRIMARY KEY(ym,k))`,
  // РД хайлтын бааз (нэр, сегмент, байцаагч) ба энэ сард сүүлд төлсөн огноо
  `CREATE TABLE IF NOT EXISTS baaz(rd TEXT PRIMARY KEY, nm TEXT, seg TEXT, b TEXT, tasag TEXT)`,
  `CREATE TABLE IF NOT EXISTS lastpay(rd TEXT PRIMARY KEY, d TEXT)`,
  // 12-23: илгээлт бүрийн өмнөх утга (засах/устгах үед хуучин утга энд үлдэнэ)
  // 12-23: ААН × татварын код — энэ сарын банкны төлөлт (ААН сонгоход Шифр мөрийн ард харуулна)
  `CREATE TABLE IF NOT EXISTS rdpay(rd TEXT, code TEXT, a REAL, PRIMARY KEY(rd, code))`,
  `CREATE TABLE IF NOT EXISTS manual_log(ym TEXT, k TEXT, rd TEXT, sh TEXT, tosov TEXT, amt REAL, pdate TEXT, hel TEXT, note TEXT, sent_at TEXT, act TEXT, at TEXT, by TEXT)`];
// 12-23 Шифрээр оруулах: manual-д нэмэлт баганууд (хуучин D1-д ALTER, аль хэдийн байвал алгасна)
const ALTER = ['hel TEXT', 'sent_at TEXT', 'dr INTEGER', 'sh TEXT', 'ph TEXT', 'cn TEXT', 'ln TEXT'];  // ln = мөрийн богино тэмдэглэл  // 12-24: ph = ярьсан утас, cn = нэр/албан тушаал
const HEL = new Set(['Утас', 'Уулзалт', 'Албан бичиг', 'Цахим']);
let schemaOk = false;
async function schema(db) {
  if (schemaOk) return;
  await db.batch(SCHEMA.map(s => db.prepare(s)));
  const have = new Set((await db.prepare('PRAGMA table_info(manual)').all()).results.map(c => c.name));
  for (const c of ALTER) if (!have.has(c.split(' ')[0])) await db.prepare('ALTER TABLE manual ADD COLUMN ' + c).run();
  schemaOk = true;
}

// Cloudflare Access JWT-г шалгаж и-мэйл авна (workers.dev-ээр header хуурамчаар илгээхээс хамгаална)
let certs = null, certsAt = 0;
const b64d = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
let whyNo = '';  // нэвтрэлт амжилтгүй болсон шалтгаан (оношлоход хариунд нэмнэ; нууц мэдээлэлгүй)
async function accessEmail(req, env) {
  whyNo = '';
  const tok = req.headers.get('Cf-Access-Jwt-Assertion'); if (!tok) { whyNo = 'Access токен алга (linktome.org хаягаар нээнэ үү, workers.dev биш)'; return null }
  const [h, p, s] = tok.split('.'); if (!s) { whyNo = 'токен буруу'; return null }
  try {
    const hd = JSON.parse(new TextDecoder().decode(b64d(h))), pl = JSON.parse(new TextDecoder().decode(b64d(p)));
    const team = `https://${env.ACCESS_TEAM || 'linktome'}.cloudflareaccess.com`;
    if (pl.iss !== team) { whyNo = 'Access баг таарахгүй: ' + String(pl.iss || '').slice(0, 80); return null }
    if (!(pl.exp > Date.now() / 1e3)) { whyNo = 'Access хугацаа дууссан — дахин нэвтэрнэ үү'; return null }
    if (!certs || Date.now() - certsAt > 3600e3) { certs = (await (await fetch(team + '/cdn-cgi/access/certs')).json()).keys; certsAt = Date.now() }
    const jwk = certs.find(k => k.kid === hd.kid); if (!jwk) { certs = null; whyNo = 'Access түлхүүр олдсонгүй — хуудсыг дахин ачаална уу'; return null }
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64d(s), new TextEncoder().encode(h + '.' + p));
    if (!ok) { whyNo = 'гарын үсэг таарахгүй'; return null }
    if (!pl.email) { whyNo = 'токенд и-мэйл алга (service token?)'; return null }
    return String(pl.email).toLowerCase();
  } catch (e) { whyNo = 'шалгах үед алдаа: ' + String(e && e.message || e).slice(0, 80); return null }
}

// Нэг мөрийн ангилал: төлөлтийг тэмдгийн огнооноос хойш (амласан огноо + 5 хоног хүртэл) → ярьж оруулсан, бусад → өөрөө
function classify(it, m) {
  const pays = JSON.parse(it.pays || '[]'); let paid = 0, talk = 0;
  const from = m && m.first_at && m.st !== 'bolomj' ? m.first_at.slice(0, 10) : null;
  let to = null; if (from && m.pdate) { const d = new Date(m.pdate + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + WIN); to = d.toISOString().slice(0, 10) }
  for (const [d, a] of pays) { paid += a; if (from && d >= from && (!to || d <= to)) talk += a }
  const p = m && P_ST[m.st] != null ? P_ST[m.st] : it.p;
  return { paid, talk, self: paid - talk, exp: Math.max(0, it.bal) * p, pp: p };
}

// Амлалтын төлөлт = илгээсэн өдрөөс (sent_at, хуучин мөрөнд at) биелэх огноо + WIN хоног хүртэл тухайн РД+төрлөөр төлсөн
function promPaid(r) {
  if (+r.dr === 1) return 0;
  const from = String(r.sent_at || r.at || '').slice(0, 10);
  let to = '9999'; if (r.pdate) { const d = new Date(r.pdate + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + WIN); to = d.toISOString().slice(0, 10) }
  return JSON.parse(r.pays || '[]').reduce((s, [d, a]) => s + (d >= from && d <= to ? a : 0), 0);
}
// Байцаагч бүрийн өмнөх 3 сарын амлалт биелэлт % (хугацаа нь өнгөрсөн амлалтаар) + өмнөх сарын нийт
async function promRates(db, ym) {
  const [y, m] = ym.split('-').map(Number), ago = n => { const d = new Date(Date.UTC(y, m - 1 - n, 1)); return d.toISOString().slice(0, 7) };
  const rs = (await db.prepare('SELECT ym, b, amt, pays, at FROM manual WHERE ym>=? AND ym<?').bind(ago(3), ym).all()).results;
  const g = {}, pm = { a: 0, p: 0 };
  for (const r of rs) { const pd = Math.min(promPaid(r), r.amt), x = g[r.b] ||= { a: 0, p: 0 }; x.a += r.amt; x.p += pd; if (r.ym === ago(1)) { pm.a += r.amt; pm.p += pd } }
  return { b: Object.fromEntries(Object.entries(g).map(([k, x]) => [k, x.a ? x.p / x.a : null])), prev: pm.a ? pm.p / pm.a : null };
}
async function hbgApi(req, env, p) {
  const db = env.HBG; if (!db) return J({ e: 'D1 (HBG) холбогдоогүй' }, 503);
  await schema(db);
  if (p === 'upload') {
    if (!env.HBG_KEY || req.headers.get('X-HBG-Key') !== env.HBG_KEY) return J({ e: 'түлхүүр буруу' }, 403);
    const b = await req.json().catch(() => null);
    if (!b || !/^\d{4}-\d{2}$/.test(b.ym) || !Array.isArray(b.items)) return J({ e: 'буруу' }, 400);
    const st = [];
    if (b.first) st.push(db.prepare('DELETE FROM items WHERE ym=?').bind(b.ym));
    for (const i of b.items) st.push(db.prepare('INSERT OR REPLACE INTO items VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(b.ym, i.k, i.rd, String(i.nm ?? '').slice(0, 120), i.code ?? '', i.torol ?? '', i.tosov ?? '', i.b ?? '', i.tasag ?? '', i.seg ?? '', i.kind ?? '', i.nas ?? '', +i.base || 0, +i.bal || 0, +i.p || 0, +i.zalr || 0, i.isnew ? 1 : 0, JSON.stringify(i.pays || [])));
    if (Array.isArray(b.users)) { st.push(db.prepare('DELETE FROM users')); for (const u of b.users) st.push(db.prepare('INSERT OR REPLACE INTO users VALUES(?,?,?,?)').bind(String(u.email).toLowerCase(), u.name ?? '', u.tasag ?? '', u.role ?? 'b')) }
    if (b.baaz_first) st.push(db.prepare('DELETE FROM baaz'));
    if (Array.isArray(b.baaz)) for (const x of b.baaz) st.push(db.prepare('INSERT OR REPLACE INTO baaz VALUES(?,?,?,?,?)').bind(String(x.rd), String(x.nm || '').slice(0, 120), x.seg || '', x.b || '', x.tasag || ''));
    if (b.baaz_hash) st.push(db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').bind('baaz_hash', b.baaz_hash));
    if (b.rdpay_first) st.push(db.prepare('DELETE FROM rdpay'));
    if (Array.isArray(b.rdpay)) for (const [rd, code, a] of b.rdpay) st.push(db.prepare('INSERT OR REPLACE INTO rdpay VALUES(?,?,?)').bind(String(rd), String(code), +a || 0));
    if (b.lastpay) { st.push(db.prepare('DELETE FROM lastpay')); for (const [rd, d] of Object.entries(b.lastpay)) st.push(db.prepare('INSERT INTO lastpay VALUES(?,?)').bind(rd, d)) }
    if (Array.isArray(b.codes)) st.push(db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').bind('codes', JSON.stringify(b.codes)));
    if (b.mpays) for (const [k, pl] of Object.entries(b.mpays)) { const [ym2, kk] = k.split('#'); st.push(db.prepare('UPDATE manual SET pays=? WHERE ym=? AND k=?').bind(JSON.stringify(pl || []), ym2, kk)) }
    if (b.last) st.push(db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').bind('asof:' + b.ym, b.asof || new Date().toISOString()));
    for (let i = 0; i < st.length; i += 200) await db.batch(st.slice(i, i + 200));
    if (b.last) await daily(db, b.ym, (b.asof || new Date().toISOString()).slice(0, 10));
    return J({ ok: 1, n: b.items.length });
  }
  if (p === 'manual') {  // Python: гараар нэмсэн мөрүүдийн РД|код (төлөлтийг нь тулгахад)
    if (!env.HBG_KEY || req.headers.get('X-HBG-Key') !== env.HBG_KEY) return J({ e: 'түлхүүр буруу' }, 403);
    // сүүлийн 4 сарын амлалт (биелэлт % тооцоход өмнөх саруудын төлөлт ч хэрэгтэй)
    const rows = (await db.prepare("SELECT ym, k, rd, code, torol, tosov, sh, at FROM manual WHERE ym>=strftime('%Y-%m', date('now','-4 months'))").all()).results;
    return J({ ok: 1, rows, baaz_hash: (await db.prepare("SELECT v FROM meta WHERE key='baaz_hash'").first())?.v || '' });
  }
  // Локал туршилт (wrangler dev): .dev.vars-д HBG_DEV_EMAIL; зөвхөн localhost дээр
  const dev = env.HBG_DEV_EMAIL && ['localhost', '127.0.0.1'].includes(new URL(req.url).hostname) ? env.HBG_DEV_EMAIL : null;
  const email = dev || await accessEmail(req, env); if (!email) return J({ e: 'нэвтрээгүй', why: whyNo }, 403);
  const me = await db.prepare('SELECT * FROM users WHERE email=?').bind(email).first();
  if (!me) return J({ e: 'эрх алга', email }, 403);
  const u = new URL(req.url), ym = u.searchParams.get('ym') || new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);  // Улаанбаатарын сар
  const scope = me.role === 'b' ? ['b=?', me.name] : me.role === 't' ? ['tasag=?', me.tasag] : ['1=?', 1];
  if (p === 'list') {
    const its = (await db.prepare(`SELECT * FROM items WHERE ym=? AND ${scope[0]}`).bind(ym, scope[1]).all()).results;
    const mk = Object.fromEntries((await db.prepare('SELECT * FROM marks WHERE ym=?').bind(ym).all()).results.map(m => [m.k, m]));
    const prev = (await db.prepare(`SELECT b, sum(exp) exp, sum(talk) talk, sum(self) self, max(d) d FROM daily WHERE ym=? AND d<(SELECT max(d) FROM daily WHERE ym=?) AND d=(SELECT max(d) FROM daily WHERE ym=? AND d<(SELECT max(d) FROM daily WHERE ym=?)) GROUP BY b`).bind(ym, ym, ym, ym).all()).results;
    const asof = (await db.prepare('SELECT v FROM meta WHERE key=?').bind('asof:' + ym).first())?.v;
    // Сонгосон оны бүх амлалт (Сар / Өссөн шүүлтийг хөтөч хийнэ) + хариуцсан ААН-ийн бааз (хүснэгтийн мөр)
    const y = /^\d{4}$/.test(u.searchParams.get('y') || '') ? u.searchParams.get('y') : ym.slice(0, 4);
    // byn = оруулсан хүний байцаагчийн нэр (users-ээс); хариуцсан байцаагч (b)-аас зөрвөл хөтөч ⚠ тэмдэглэнэ
    const unm = Object.fromEntries((await db.prepare('SELECT email, name FROM users').all()).results.map(x => [x.email, x.name]));
    const prom = (await db.prepare(`SELECT * FROM manual WHERE ym LIKE ? AND ${scope[0]}`).bind(y + '-%', scope[1]).all()).results.map(r => ({ ...r, byn: unm[r.by] || r.by, pays: JSON.parse(r.pays || '[]') }));
    const baaz = (await db.prepare(`SELECT rd, nm, seg, b, tasag FROM baaz WHERE ${scope[0]}`).bind(scope[1]).all()).results.map(r => [r.rd, r.nm, r.seg, r.b, r.tasag]);
    const rates = await promRates(db, ym);
    const codes = JSON.parse((await db.prepare("SELECT v FROM meta WHERE key='codes'").first())?.v || '[]');
    const lc = Object.fromEntries((await db.prepare("SELECT k, count(*) n FROM manual_log WHERE act!='send' AND ym LIKE ? GROUP BY k").bind(y + '-%').all()).results.map(r => [r.k, r.n]));
    return J({ lc, me: { email, name: me.name, tasag: me.tasag, role: me.role }, ym, y, asof, win: WIN, pst: P_ST, prev, prom, rates, codes, baaz,
      items: its.map(i => { const m = mk[i.k] || null; return { ...i, pays: JSON.parse(i.pays || '[]'), m: m && { st: m.st, pdate: m.pdate, note: m.note, at: m.at, first_at: m.first_at }, c: classify(i, m) } }) });
  }
  if (p === 'find') {  // РД эсвэл нэрээр хайх (12 хүртэл)
    const q = (u.searchParams.get('q') || '').trim(); if (q.length < 2) return J({ rows: [] });
    return J({ rows: (await db.prepare('SELECT * FROM baaz WHERE rd LIKE ? OR nm LIKE ? LIMIT 12').bind(q.toUpperCase() + '%', '%' + q + '%').all()).results });
  }
  if (p === 'rd') {  // сонгосон ААН-ийн зөвлөмж: өр/ногдол (төрлөөр), сүүлд төлсөн, өмнөх амлалт
    const rd = (u.searchParams.get('rd') || '').trim();
    const bz = await db.prepare('SELECT * FROM baaz WHERE rd=?').bind(rd).first();
    const hint = (await db.prepare('SELECT code, kind, bal, pays FROM items WHERE ym=? AND rd=?').bind(ym, rd).all()).results;
    const lp = (await db.prepare('SELECT d FROM lastpay WHERE rd=?').bind(rd).first())?.d || null;
    const pr = (await db.prepare("SELECT amt, pays, at, pdate FROM manual WHERE rd=? AND pdate<date('now')").bind(rd).all()).results;
    let kept = 0; for (const r of pr) if (promPaid(r) >= r.amt * 0.999) kept++;
    const pay = Object.fromEntries((await db.prepare('SELECT code, a FROM rdpay WHERE rd=?').bind(rd).all()).results.map(r => [r.code, r.a]));
    return J({ baaz: bz, pay, hint: hint.map(h => ({ ...h, pays: JSON.parse(h.pays || '[]') })), lastpay: lp, prev: { n: pr.length, kept } });
  }
  if (p === 'add' && req.method === 'POST') {
    // 12-23 Bayanaa: дүнг ЗӨВХӨН ААН сонгосны дараа, тухайн ААН-ийг хариуцсан байцаагч өөрийн эрхээр илгээнэ (дарга, удирдлага, админ — зөвхөн харах).
    // Байцаагчийг хүсэлтээс бус нэвтрэлтээс (me) тогтооно. Илгээсэн цаг (sent_at) серверийн цаг — хөтчөөс засагдахгүй.
    // Мөр: k хоосон → шинэ; k байвал хуучин утгыг manual_log-д хадгалаад шинэчилнэ; amt 0 → устгана (түүхэнд үлдэнэ).
    const b = await req.json().catch(() => null), rd = String(b && b.rd || '').trim().toUpperCase();
    if (!/^[\wА-ЯӨҮЁ]{4,12}$/.test(rd)) return J({ e: 'ААН-ийг (РД) хайж сонгоно уу' }, 400);
    if (me.role !== 'b') return J({ e: 'Дүнг зөвхөн хариуцсан байцаагч оруулна' }, 403);
    const bz = await db.prepare('SELECT * FROM baaz WHERE rd=?').bind(rd).first();
    if (!bz || bz.b !== me.name) return J({ e: 'Энэ ААН таны хариуцсан ААН биш' }, 403);
    const old = !!(b && b.pdate);  // хуучин цонх (нэг огноо бүх мөрөнд)
    const L = Array.isArray(b && b.lines) ? b.lines.slice(0, 40) : [];
    const cur = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);
    const now = new Date().toISOString(), nm = String(b.nm || bz.nm || '').slice(0, 120), hel = HEL.has(b.hel) ? b.hel : '', note = String(b.note || '').slice(0, 200), ph = String(b.ph || '').replace(/[^\d+ \-,]/g, '').slice(0, 40), cn = String(b.cn || '').slice(0, 80), lnote = [note, ph && '📞' + ph, cn && '👤' + cn].filter(Boolean).join(' | '), st = [];
    for (const [i, l] of L.entries()) {
      const amt = Math.round((+l.amt || 0) * 10) / 10, pd = l.pdate || b.pdate, k = typeof l.k === 'string' ? l.k : '', ln = String(l.ln || '').slice(0, 120);  // мянган ₮, 1 орон
      if (amt < 0 || amt > 1e9 || (amt > 0 && !/^\d{4}-\d{2}-\d{2}$/.test(pd || ''))) return J({ e: 'Дүн, биелэх огноог зөв оруулна уу' }, 400);
      if (amt > 0 && !old && pd < new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)) return J({ e: 'Биелэх огноо өнгөрсөн байна' }, 400);
      const lym = pd && pd.slice(0, 7) > cur ? pd.slice(0, 7) : cur;  // дараа сарын огноо → тэр сарын ХБГ-д
      if (k) {
        const o = await db.prepare('SELECT * FROM manual WHERE k=?').bind(k).first();
        if (!o || o.rd !== rd || o.b !== me.name) return J({ e: 'Энэ мөрийг засах эрхгүй' }, 403);
        st.push(db.prepare('INSERT INTO manual_log VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(o.ym, k, o.rd, o.sh || o.torol, o.tosov, o.amt, o.pdate, o.hel, [o.note, o.ph && '📞' + o.ph, o.cn && '👤' + o.cn, o.ln && '💬' + o.ln].filter(Boolean).join(' | '), o.sent_at || o.at, amt > 0 ? 'edit' : 'del', now, email));
        st.push(amt > 0 ? db.prepare('UPDATE manual SET ym=?, amt=?, pdate=?, hel=?, note=?, sent_at=?, dr=0, ph=?, cn=?, ln=? WHERE k=?').bind(lym, amt, pd, hel || o.hel, note || o.note, now, ph || o.ph || '', cn || o.cn || '', ln, k)
          : db.prepare('DELETE FROM manual WHERE k=?').bind(k));
      } else if (amt > 0) {
        const sh = String(l.sh || l.torol || '').slice(0, 120), code = String(l.code || '').slice(0, 200), nk = `M|${rd}|${code.split(',')[0]}|${Date.now()}${i}`;
        st.push(db.prepare('INSERT INTO manual(ym,k,rd,nm,code,torol,tosov,amt,pdate,b,tasag,by,at,pays,note,hel,sent_at,dr,sh,ph,cn,ln) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .bind(old ? cur : lym, nk, rd, nm, code, String(l.torol || sh).slice(0, 120), String(l.tosov || '').slice(0, 40), amt, pd, me.name, me.tasag || bz.tasag || '', email, now, '[]', note, hel, now, 0, sh, ph, cn, ln));
        st.push(db.prepare('INSERT INTO manual_log VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(lym, nk, rd, sh, String(l.tosov || ''), amt, pd, hel, [lnote, ln && '💬' + ln].filter(Boolean).join(' | '), now, 'send', now, email));
      }
    }
    if (!st.length) return J({ e: 'Дор хаяж 1 мөрөнд дүн оруулна уу' }, 400);
    await db.batch(st);
    return J({ ok: 1, n: L.length, at: now });
  }
  if (p === 'log') {  // нэг мөрийн өмнөх утгууд (хамрах хүрээнд)
    const k = u.searchParams.get('k') || '', o = await db.prepare(`SELECT k FROM manual WHERE k=? AND ${scope[0]}`).bind(k, scope[1]).first();
    if (!o) return J({ rows: [] });
    return J({ rows: (await db.prepare("SELECT * FROM manual_log WHERE k=? AND act!='send' ORDER BY at DESC LIMIT 20").bind(k).all()).results });
  }
  if (p === 'del' && req.method === 'POST') {
    const b = await req.json().catch(() => null), r = b && await db.prepare('SELECT by FROM manual WHERE k=?').bind(b.k).first();
    if (!r) return J({ e: 'мөр алга' }, 404);
    if (r.by !== email && me.role !== 'a') return J({ e: 'эрхгүй' }, 403);
    const o = await db.prepare('SELECT * FROM manual WHERE k=?').bind(b.k).first();
    await db.batch([db.prepare('INSERT INTO manual_log VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(o.ym, o.k, o.rd, o.sh || o.torol, o.tosov, o.amt, o.pdate, o.hel, o.note, o.sent_at || o.at, 'del', new Date().toISOString(), email),
      db.prepare('DELETE FROM manual WHERE k=?').bind(b.k)]);
    return J({ ok: 1 });
  }
  if (p === 'mark' && req.method === 'POST') {
    const b = await req.json().catch(() => null);
    if (!b || !ST_OK.has(b.st) || typeof b.k !== 'string') return J({ e: 'буруу' }, 400);
    const it = await db.prepare('SELECT b, tasag, NULL at FROM items WHERE ym=? AND k=?').bind(ym, b.k).first();
    if (!it) return J({ e: 'мөр алга' }, 404);
    const can = me.role === 'b' && it.b === me.name;
    if (!can) return J({ e: 'эрхгүй' }, 403);
    const pd = /^\d{4}-\d{2}-\d{2}$/.test(b.pdate || '') ? b.pdate : null, note = String(b.note || '').slice(0, 200), now = new Date().toISOString();
    const old = await db.prepare('SELECT first_at FROM marks WHERE ym=? AND k=?').bind(ym, b.k).first();
    await db.batch([
      db.prepare('INSERT OR REPLACE INTO marks VALUES(?,?,?,?,?,?,?,?)').bind(ym, b.k, b.st, pd, note, b.st ? (old && old.first_at) || it.at || now : null, now, email),
      db.prepare('INSERT INTO marks_log VALUES(?,?,?,?,?,?,?)').bind(ym, b.k, b.st, pd, note, now, email)]);
    return J({ ok: 1, at: now });
  }
  return J({ e: 'алга' }, 404);
}

// Өдрийн нэгтгэл (байцаагчаар) — "өчигдрөөс ±" харуулахад
async function daily(db, ym, d) {
  const its = (await db.prepare('SELECT * FROM items WHERE ym=?').bind(ym).all()).results;
  const mk = Object.fromEntries((await db.prepare('SELECT * FROM marks WHERE ym=?').bind(ym).all()).results.map(m => [m.k, m]));
  const g = {};
  for (const i of its) { const c = classify(i, mk[i.k]), x = g[i.b] ||= { n: 0, marked: 0, exp: 0, paid: 0, talk: 0, self: 0 }; x.n++; if (mk[i.k] && mk[i.k].st) x.marked++; x.exp += c.exp; x.paid += c.paid; x.talk += c.talk; x.self += c.self }
  const st = Object.entries(g).map(([b, x]) => db.prepare('INSERT OR REPLACE INTO daily VALUES(?,?,?,?,?,?,?,?,?)').bind(ym, d, b, x.n, x.marked, x.exp, x.paid, x.talk, x.self));
  for (let i = 0; i < st.length; i += 200) await db.batch(st.slice(i, i + 200));
}

// Зочин нэвтрэлт (12-24): linktome.org/u/ → нэвтрэх код (OTP-гүй). CF Access дээр /u/* Bypass.
// Cloudflare secret (git-д байхгүй): GUEST = "код:2027-01-15,код2:2027-02-01", GUEST_PW = tax.enc.json-ийн нууц үг.
// Хугацаа = Улаанбаатарын цагаар тухайн өдрийг дуустал. Код богино (3 орон) тул: IP тутамд 5 буруу оролдлого → 15 мин түгжинэ (KV PUSH, gl:<ip>).
const G_OK = /^(tax\.enc\.json|tax\.status\.json|logo\.png)$/, G_HD = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' };
async function guest(req, env, u) {
  if (u.pathname === '/u') return Response.redirect(u.origin + '/u/', 302);
  const f = u.pathname.slice(3);
  if (f === 'until') { // нэвтрэх карт дээр "түр линк · … хүртэл"; хүчинтэй код байхгүй бол холбоосыг нууна
    const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    const ds = String(env.GUEST || '').split(',').map(x => (x.trim().split(':')[1] || '')).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= today).sort();
    return ds.length ? J({ until: ds[ds.length - 1] }) : J({ off: 1 });
  }
  if (f === 'login') {
    if (req.method !== 'POST') return J({ e: 'POST' }, 405);
    const ip = req.headers.get('cf-connecting-ip') || '?', lk = 'gl:' + ip, bad = +(await env.PUSH.get(lk)) || 0;
    if (bad >= 5) return J({ e: '🔒 Олон удаа буруу оруулсан. 15 минутын дараа дахин оролдоно уу' }, 429);
    const c = String(((await req.json().catch(() => ({}))) || {}).c || '').trim();
    const ent = c && String(env.GUEST || '').split(',').map(x => x.trim().split(':')).find(x => x[0] === c);
    if (!ent || !env.GUEST_PW) { await env.PUSH.put(lk, String(bad + 1), { expirationTtl: 900 }); await new Promise(r => setTimeout(r, 1000)); return J({ e: `Код буруу байна (${4 - bad} оролдлого үлдсэн)` }, 403) }
    const until = ent[1] || '', today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || today > until) return J({ e: '⏳ Кодын хугацаа дууссан' }, 410);
    return J({ pw: env.GUEST_PW, until });
  }
  let r;
  if (f === '' || f === 'index.html') r = await env.ASSETS.fetch(new Request(new URL('/', u), req));
  else if (G_OK.test(f)) r = await env.ASSETS.fetch(new Request(new URL('/' + f, u), req));
  else return new Response('', { status: 404 });
  const res = new Response(r.body, r); for (const k in G_HD) res.headers.set(k, G_HD[k]); return res;
}

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname.startsWith('/u/')) return guest(req, env, u).catch(e => J({ e: String(e && e.message || e) }, 500));
    if (u.pathname.startsWith('/api/push/')) return api(req, env, u.pathname.slice(10));
    if (u.pathname.startsWith('/api/hbg/')) return hbgApi(req, env, u.pathname.slice(9)).catch(e => J({ e: String(e && e.message || e) }, 500));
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
