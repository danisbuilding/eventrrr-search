// Gossip for Eventrrr Search: the owner's private dashboard at gossip-eventrrr-search.danisbuilding.cc, and the
// collection behind it (the /api/hit beacon in public/g.js, logActivity in /api/search and /api/log, countRequest
// on every /api answer). Tables: gossip/schema.sql, in the D1 database eventrrr-search-gossip, bound as GOSSIP_DB.
//
// What is stored: hashed visitor ids, page kinds, short labels (a "when" pick, a category, a city slug), counts and
// timings. Never keywords, event titles, IP addresses or account details. Search's own query log stays in Scout IQ.
import { dashHtml } from './gossip-page.js';

export const GOSSIP_HOST = 'gossip-eventrrr-search.danisbuilding.cc';
export const SITE_HOST = 'search.eventrrr.com';

// Cloudflare Access app "Gossip danisbuilding + Center" (Zero Trust team polished-night-9763),
// which also covers this hostname. Either value blank = every request refused.
export const ACCESS_TEAM_DOMAIN = 'polished-night-9763.cloudflareaccess.com';
export const ACCESS_AUD = '20c8112fad8f3e0da6799c0f455ffdd1931c94317c8b242b9b2d3cf70278cccf';
export const ALLOWED_EMAILS = ['code@danielstringer.com'];

// Everything before this was DP testing. Older rows stay; move this back to show them.
// Keep danisbuilding-site lib/eventrrr-search.js in step.
export const COUNTING_FROM = '2026-12-11T18:00:00.000Z'; // Dec 11, noon Mexico City

// Set on search.eventrrr.com by /count when the owner switches a browser off. Bots and test mode aren't counted either.
export const UNCOUNTED_COOKIE = 'es_uncounted';

/* ---- Access token check ------------------------------------------------- */

const b64url = (s) => {
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
};
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64url(s)));

let certCache = { at: 0, team: '', keys: [] };
async function accessKeys(team, force) {
  if (!force && certCache.team === team && Date.now() - certCache.at < 3600e3) return certCache.keys;
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`certs ${res.status}`);
  const { keys } = await res.json();
  certCache = { at: Date.now(), team, keys: keys || [] };
  return certCache.keys;
}

function tokenFrom(request) {
  const header = request.headers.get('cf-access-jwt-assertion');
  if (header) return header;
  const m = (request.headers.get('cookie') || '').match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return m ? m[1] : null;
}

/** The signed-in email, or null. Fails closed on anything unexpected. */
export async function verifyAccess(request, env = {}) {
  const team = env.ACCESS_TEAM_DOMAIN || ACCESS_TEAM_DOMAIN;
  const aud = env.ACCESS_AUD || ACCESS_AUD;
  if (!team || !aud) return null;
  const jwt = tokenFrom(request);
  if (!jwt) return null;
  try {
    const [h, p, sig] = jwt.split('.');
    if (!h || !p || !sig) return null;
    const header = b64urlJson(h);
    const claims = b64urlJson(p);
    if (header.alg !== 'RS256') return null;
    if (claims.iss !== `https://${team}`) return null;
    const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!auds.includes(aud)) return null;
    if (!claims.exp || claims.exp * 1000 < Date.now()) return null;
    let jwk = (await accessKeys(team)).find((k) => k.kid === header.kid);
    if (!jwk) jwk = (await accessKeys(team, true)).find((k) => k.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url(sig), new TextEncoder().encode(`${h}.${p}`));
    if (!ok) return null;
    const email = String(claims.email || '').toLowerCase();
    return email && ALLOWED_EMAILS.includes(email) ? email : null;
  } catch {
    return null;
  }
}


/* ---- collection --------------------------------------------------------- */

export const VIEW_KINDS = new Set(['home', 'results', 'legal', 'other']);
const PAGE_ACTS = new Set(['signin_opened']);
const NOT_A_PERSON = /bot|crawl|spider|slurp|headless|lighthouse|pingdom|preview|facebookexternalhit|whatsapp|telegram|discord|slack|embedly|quora|playwright/i;
const METRICS = { lcp: [100, 300], inp: [8, 200], cls: [0.01, 100] }; // histogram step, max bucket
export const ACTIONS = new Set(['open', 'add', 'link', 'more']);

export const isUncounted = (request) => new RegExp(`(?:^|;\\s*)${UNCOUNTED_COOKIE}=1`).test(request.headers.get('cookie') || '');
const isBot = (request) => NOT_A_PERSON.test(request.headers.get('user-agent') || '');
export const label = (v, max = 24) => (v == null ? null : String(v).toLowerCase().replace(/[^a-z0-9_&+ -]/g, '').trim().slice(0, max) || null);
const today = () => new Date().toISOString().slice(0, 10);

let salt = null;
async function saltFor(db) {
  if (salt) return salt;
  const fresh = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');
  await db.prepare("INSERT OR IGNORE INTO gossip_meta (k, v) VALUES ('visitor_salt', ?)").bind(fresh).run();
  salt = (await db.prepare("SELECT v FROM gossip_meta WHERE k = 'visitor_salt'").first()).v;
  return salt;
}
export async function visitorId(db, request) {
  const ip = request.headers.get('cf-connecting-ip') || '';
  const ua = request.headers.get('user-agent') || '';
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${await saltFor(db)}|${ip}|${ua}`)));
  return Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}
export function refHost(raw, request) {
  try {
    const h = new URL(String(raw || '')).hostname.toLowerCase().replace(/^www\./, '');
    const own = [SITE_HOST, new URL(request.url).hostname.replace(/^www\./, '')];
    if (!h || own.includes(h) || !/^[a-z0-9.-]{1,60}$/.test(h)) return '';
    if (/(^|\.)whatsapp\.(com|net)$|^wa\.me$/.test(h)) return 'whatsapp';
    if (/(^|\.)instagram\.com$|^l\.instagram\.com$/.test(h)) return 'instagram';
    if (/(^|\.)google\./.test(h)) return 'google';
    return h;
  } catch {
    return '';
  }
}
function countryOf(request) {
  const c = request.cf?.country;
  return typeof c === 'string' && /^[A-Z]{2}$/.test(c) && c !== 'XX' && c !== 'T1' ? c : null;
}

/** One beacon. Body: {t:"view", k, r} | {t:"act", k} | {t:"vitals", k, lcp, inp, cls}. */
export async function recordHit(db, request, body) {
  if (!db || !body || typeof body !== 'object' || isBot(request) || isUncounted(request)) return;
  const day = today();
  const kind = VIEW_KINDS.has(body.k) ? body.k : 'other';
  if (body.t === 'view') {
    const vid = await visitorId(db, request);
    await db.batch([
      db.prepare('INSERT OR IGNORE INTO gossip_visitor_days (day, vid, kind, country) VALUES (?, ?, ?, ?)').bind(day, vid, kind, countryOf(request)),
      db.prepare('INSERT INTO gossip_page_views (day, kind, ref, n) VALUES (?, ?, ?, 1) ON CONFLICT(day, kind, ref) DO UPDATE SET n = n + 1')
        .bind(day, kind, refHost(body.r, request)),
    ]);
  } else if (body.t === 'act' && PAGE_ACTS.has(body.k)) {
    const vid = await visitorId(db, request);
    await db.prepare('INSERT INTO gossip_activity (at, kind, vid) VALUES (?, ?, ?)').bind(new Date().toISOString(), body.k, vid).run();
  } else if (body.t === 'vitals') {
    const stmts = [];
    for (const [metric, [step, max]] of Object.entries(METRICS)) {
      const v = Number(body[metric]);
      if (!Number.isFinite(v) || v < 0) continue;
      const b = Math.min(max, Math.floor(v / step));
      stmts.push(db.prepare('INSERT INTO gossip_vitals (day, kind, metric, b, n) VALUES (?, ?, ?, ?, 1) ON CONFLICT(day, kind, metric, b) DO UPDATE SET n = n + 1')
        .bind(day, kind, metric, b));
    }
    if (stmts.length) await db.batch(stmts);
  }
}

/**
 * Something happened on a request: a search, or an open/add/link/more from /api/log. Bots and uncounted
 * browsers are skipped. Never throws; hand the promise to waitUntil.
 * fields: { city, detail, cat, kw (0 none · 1 matched · 2 matched nothing, dropped), results, ms }
 */
export function logActivity(env, kind, request, f = {}) {
  const db = env?.GOSSIP_DB;
  if (!db || !request || isUncounted(request) || isBot(request)) return Promise.resolve();
  return (async () => {
    const vid = await visitorId(db, request);
    await db.prepare('INSERT INTO gossip_activity (at, kind, vid, city, detail, cat, kw, results, ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(new Date().toISOString(), kind, vid, label(f.city, 12), label(f.detail), label(f.cat, 30),
        f.kw == null ? null : Number(f.kw) || 0, f.results == null ? null : Math.max(0, Number(f.results) || 0),
        f.ms == null ? null : Math.max(0, Math.round(Number(f.ms) || 0))).run();
  })().catch((e) => console.error('gossip log', kind, e.message));
}

/** The labels a search is filed under, from the page's request and the answer. */
export function searchFields(body, result, ms) {
  const f = (body && body.filters) || {};
  const cats = Array.isArray(f.categories) ? f.categories.filter(Boolean) : [];
  const text = typeof f.text === 'string' ? f.text.trim() : '';
  const dropped = !!text && (result.relaxed_by || []).some((x) => String(x).toLowerCase().includes(text.toLowerCase()));
  const when = body && body.browse ? (typeof f.when === 'string' ? f.when : f.from ? 'custom' : 'any') : body && body.parse === 'keywords' ? 'old link' : 'sentence';
  return {
    city: result.filters?.city || body?.city || null,
    detail: when,
    cat: cats.length > 1 ? 'several' : cats[0] || '',
    kw: text ? (dropped ? 2 : 1) : 0,
    results: (result.results || []).length + (result.more || []).length,
    ms,
  };
}

/** Every /api answer: one daily total, and 5xx errors. The beacon itself isn't counted. */
export async function countRequest(env, status) {
  const db = env?.GOSSIP_DB;
  if (!db) return;
  await db.prepare('INSERT INTO gossip_api_daily (day, total, errors) VALUES (?, 1, ?) ON CONFLICT(day) DO UPDATE SET total = total + 1, errors = errors + excluded.errors')
    .bind(today(), status >= 500 ? 1 : 0).run();
}

/* ---- figures ------------------------------------------------------------ */

export const RANGES = { '24h': 1, '7d': 7, '30d': 30 };
const share = (a, b) => (b ? a / b : null);

function dayList(fromDay, toDay) {
  const out = [];
  const d = new Date(`${fromDay}T00:00:00Z`);
  const end = new Date(`${toDay}T00:00:00Z`);
  while (d <= end && out.length < 800) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function p75(rows, step) {
  const total = rows.reduce((s, r) => s + r.n, 0);
  if (!total) return null;
  let seen = 0;
  for (const r of [...rows].sort((a, b) => a.b - b.b)) {
    seen += r.n;
    if (seen >= total * 0.75) return (r.b + 1) * step;
  }
  return null;
}
const GOOD = { lcp: 2500, inp: 200, cls: 0.1 };
const POOR = { lcp: 4000, inp: 500, cls: 0.25 };
function speedOf(rows, metric) {
  const [step] = METRICS[metric];
  const mine = rows.filter((r) => r.metric === metric);
  const total = mine.reduce((s, r) => s + r.n, 0);
  if (!total) return null;
  const good = mine.filter((r) => (r.b + 1) * step <= GOOD[metric] + 1e-9).reduce((s, r) => s + r.n, 0);
  const poor = mine.filter((r) => r.b * step >= POOR[metric] - 1e-9).reduce((s, r) => s + r.n, 0);
  return { p75: p75(mine, step), good: good / total, poor: poor / total, n: total };
}
function quantile(sorted, q) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

export async function gossipStats(db, rangeKey = '7d', { countingFrom = COUNTING_FROM, now = Date.now() } = {}) {
  const days = RANGES[rangeKey];
  const range = days ? rangeKey : 'all';
  const asked = days ? new Date(now - days * 864e5).toISOString() : '0000';
  const since = asked > countingFrom ? asked : countingFrom;
  const sinceDay = since.slice(0, 10);
  const todayDay = new Date(now).toISOString().slice(0, 10);

  const one = async (sql, ...a) => ((await db.prepare(sql).bind(...a).first()) || {}).n || 0;
  const all = async (sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [];
  const visitorsOf = (kind) => (kind
    ? one('SELECT COUNT(DISTINCT vid) AS n FROM gossip_visitor_days WHERE day >= ? AND kind = ?', sinceDay, kind)
    : one('SELECT COUNT(DISTINCT vid) AS n FROM gossip_visitor_days WHERE day >= ?', sinceDay));
  const times = (kind) => one('SELECT COUNT(*) AS n FROM gossip_activity WHERE kind = ? AND at >= ?', kind, since);
  const who = (kind) => one('SELECT COUNT(DISTINCT vid) AS n FROM gossip_activity WHERE kind = ? AND at >= ?', kind, since);
  const S = "kind = 'search' AND at >= ?";

  const [visitors, resultVisitors, views, searches, searchers, opens, openers, adds, adders, links, linkers, mores,
         signins, zero, kwUsed, kwDropped] = await Promise.all([
    visitorsOf(), visitorsOf('results'),
    one('SELECT COALESCE(SUM(n), 0) AS n FROM gossip_page_views WHERE day >= ?', sinceDay),
    times('search'), who('search'), times('open'), who('open'), times('add'), who('add'), times('link'), who('link'), times('more'),
    who('signin_opened'),
    one(`SELECT COUNT(*) AS n FROM gossip_activity WHERE ${S} AND results = 0`, since),
    one(`SELECT COUNT(*) AS n FROM gossip_activity WHERE ${S} AND kw >= 1`, since),
    one(`SELECT COUNT(*) AS n FROM gossip_activity WHERE ${S} AND kw = 2`, since),
  ]);

  const [byCat, byWhen, byCity, sources, kinds, countries, log, vitals, api, dVisitors, dAct, searchMs, resultCounts, agentRows] = await Promise.all([
    all(`SELECT COALESCE(cat, '') AS k, COUNT(*) AS n, SUM(CASE WHEN results = 0 THEN 1 ELSE 0 END) AS zero FROM gossip_activity WHERE ${S} GROUP BY k ORDER BY n DESC LIMIT 15`, since),
    all(`SELECT COALESCE(detail, '') AS k, COUNT(*) AS n FROM gossip_activity WHERE ${S} GROUP BY k ORDER BY n DESC`, since),
    all(`SELECT COALESCE(city, '') AS k, COUNT(*) AS n FROM gossip_activity WHERE ${S} GROUP BY k ORDER BY n DESC LIMIT 8`, since),
    all('SELECT ref, SUM(n) AS n FROM gossip_page_views WHERE day >= ? GROUP BY ref ORDER BY n DESC LIMIT 8', sinceDay),
    all('SELECT kind, SUM(n) AS n FROM gossip_page_views WHERE day >= ? GROUP BY kind ORDER BY n DESC', sinceDay),
    all('SELECT country, COUNT(DISTINCT vid) AS n FROM gossip_visitor_days WHERE day >= ? GROUP BY country ORDER BY n DESC, country LIMIT 10', sinceDay),
    all("SELECT at, kind, city, detail, cat, kw, results FROM gossip_activity WHERE at >= ? AND kind != 'signin_opened' ORDER BY at DESC, id DESC LIMIT 100", since),
    all('SELECT kind, metric, b, SUM(n) AS n FROM gossip_vitals WHERE day >= ? GROUP BY kind, metric, b', sinceDay),
    db.prepare('SELECT COALESCE(SUM(total), 0) AS total, COALESCE(SUM(errors), 0) AS errors FROM gossip_api_daily WHERE day >= ?').bind(sinceDay).first(),
    all('SELECT day, COUNT(DISTINCT vid) AS n FROM gossip_visitor_days WHERE day >= ? GROUP BY day', sinceDay),
    all(`SELECT substr(at, 1, 10) AS day, kind, COUNT(*) AS n FROM gossip_activity
         WHERE at >= ? AND kind IN ('search', 'open', 'add', 'link') GROUP BY day, kind`, since),
    all(`SELECT ms AS v FROM gossip_activity WHERE ${S} AND ms IS NOT NULL ORDER BY ms LIMIT 5000`, since),
    all(`SELECT results AS v FROM gossip_activity WHERE ${S} AND results IS NOT NULL ORDER BY results LIMIT 5000`, since),
    // Calls from people's AI agents through search.eventrrr.com/mcp (JBond, functions/mcp.js).
    all('SELECT tool, SUM(n) AS n, SUM(CASE WHEN ok = 0 THEN n ELSE 0 END) AS errors FROM agent_calls WHERE day >= ? GROUP BY tool ORDER BY n DESC', sinceDay),
  ]);

  const msList = searchMs.map((r) => r.v);
  const resList = resultCounts.map((r) => r.v);
  const speed = {
    lcp: speedOf(vitals, 'lcp'), inp: speedOf(vitals, 'inp'), cls: speedOf(vitals, 'cls'),
    search: msList.length ? { p50: quantile(msList, 0.5), p75: quantile(msList, 0.75), p95: quantile(msList, 0.95), n: msList.length } : null,
  };
  const apiTotal = api?.total || 0;
  const floor = new Date(now - 365 * 864e5).toISOString().slice(0, 10); // chart at most a year
  const series = dayList(sinceDay > floor ? sinceDay : floor, todayDay).map((day) => {
    const act = (k) => (dAct.find((r) => r.day === day && r.kind === k) || {}).n || 0;
    return { day, visitors: (dVisitors.find((r) => r.day === day) || {}).n || 0, searches: act('search'), opens: act('open'), adds: act('add'), links: act('link') };
  });

  return {
    range,
    generated: new Date(now).toISOString(),
    countingFrom,
    since,
    tiles: {
      visitors, searches, opens, adds, links, searchers, openers, adders, linkers,
      searchRate: share(searchers, visitors),
      openRate: share(openers, searchers),
      perSearcher: searchers ? searches / searchers : null,
    },
    path: [
      { step: 'Visitors', n: visitors, key: 'visitors' },
      { step: 'Searched', n: searchers, key: 'searchers' },
      { step: 'Opened an event', n: openers, key: 'openers' },
      { step: 'Went to the listing', n: linkers, key: 'linkers' },
      { step: 'Opened sign-in', n: signins, key: 'signins' },
      { step: 'Saved to Eventrrr', n: adders, key: 'adders' },
    ],
    searches: {
      searches, searchers, zero, zeroShare: share(zero, searches), kwUsed, kwShare: share(kwUsed, searches), kwDropped,
      kwDroppedShare: share(kwDropped, kwUsed), mores,
      medianResults: quantile(resList, 0.5),
      byCat: byCat.map((r) => ({ cat: r.k, n: r.n, zero: r.zero, share: share(r.n, searches) })),
      byWhen: byWhen.map((r) => ({ when: r.k, n: r.n, share: share(r.n, searches) })),
      byCity: byCity.map((r) => ({ city: r.k, n: r.n, share: share(r.n, searches) })),
    },
    reach: {
      visitors, views, resultVisitors, signins,
      byKind: kinds,
      sources: sources.map((r) => ({ ref: r.ref || 'direct', n: r.n, share: share(r.n, views) })),
      countries: countries.map((r) => ({ country: r.country || null, n: r.n, share: share(r.n, visitors) })),
    },
    speed: { ...speed, api: { total: apiTotal, errors: api?.errors || 0, errorRate: share(api?.errors || 0, apiTotal) } },
    agents: {
      calls: agentRows.reduce((a, r) => a + r.n, 0),
      errors: agentRows.reduce((a, r) => a + r.errors, 0),
      byTool: agentRows,
    },
    series,
    log,
  };
}

/* ---- the dashboard host ------------------------------------------------- */

const plain = (status, text) => new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

/** Everything on gossip-eventrrr-search.danisbuilding.cc: the page and /stats, only past Access and the token check. */
export async function serveGossip(request, env) {
  const url = new URL(request.url);
  const who = await verifyAccess(request, env);
  if (!who) return plain(403, 'Forbidden');
  if (request.method !== 'GET') return plain(405, 'Method not allowed');
  if (!env.GOSSIP_DB) return plain(503, 'Gossip database not bound');
  if (url.pathname === '/stats') {
    const r = url.searchParams.get('range');
    const data = await gossipStats(env.GOSSIP_DB, RANGES[r] || r === 'all' ? r : '7d');
    return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    return new Response(dashHtml, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
  }
  return plain(404, 'Not found');
}

/* ---- the owner's switch on search.eventrrr.com/count ---------------------- */

/** A tiny page that shows whether this browser is counted, with one button to flip it. */
export function countPage(request) {
  const url = new URL(request.url);
  const uncounted = isUncounted(request);
  const set = url.searchParams.get('set');
  if (set === 'off' || set === 'on') {
    const cookie = set === 'off'
      ? `${UNCOUNTED_COOKIE}=1; Path=/; Secure; SameSite=Lax; Max-Age=${400 * 86400}`
      : `${UNCOUNTED_COOKIE}=; Path=/; Secure; SameSite=Lax; Max-Age=0`;
    return new Response(null, { status: 303, headers: { location: '/count', 'set-cookie': cookie, 'cache-control': 'no-store' } });
  }
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Usage counts · Eventrrr Search</title><link rel="icon" href="/assets/favicon.png">
<style>body{margin:0;font:16px/1.5 Inter,Helvetica,Arial,sans-serif;color:#1C1917;display:grid;place-items:center;min-height:100vh;padding:24px;box-sizing:border-box}
main{max-width:420px}h1{font-size:22px;margin:0 0 8px}p{color:#44403C;margin:0 0 20px}a.b{display:inline-block;padding:10px 18px;border-radius:20px;text-decoration:none;font-weight:500;background:${uncounted ? '#EA580C' : '#1C1917'};color:#fff}
.s{font-weight:600;color:${uncounted ? '#2E6957' : '#C2410C'}}a.h{display:block;margin-top:18px;color:#626D88;font-size:14px}</style></head>
<body><main><h1>Usage counts</h1>
<p>This browser is <span class="s">${uncounted ? 'not counted' : 'counted'}</span> in Eventrrr Search's own usage counts. The switch is kept for about a year in a cookie on this browser only.</p>
<a class="b" href="/count?set=${uncounted ? 'on' : 'off'}">${uncounted ? 'Count this browser again' : 'Stop counting this browser'}</a>
<a class="h" href="/">Back to Search</a></main></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
}
