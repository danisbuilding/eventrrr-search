// Gossip for Eventrrr Search: collection, figures and the two hosts, against a real SQLite with gossip/schema.sql.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { recordHit, logActivity, countRequest, gossipStats, searchFields, refHost, serveGossip, countPage, GOSSIP_HOST } from '../lib/gossip.js';
import { dashHtml } from '../lib/gossip-page.js';
import { onRequest as middleware } from '../functions/_middleware.js';

// A D1-shaped wrapper over node:sqlite
function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../gossip/schema.sql', import.meta.url), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => db.prepare(sql).run(...args),
  });
  return { prepare: (sql) => stmt(sql), batch: async (list) => { for (const s of list) await s.run(); }, raw: db };
}
const req = (ua = 'Mozilla/5.0 Safari', ip = '1.2.3.4', cookie = '', url = 'https://search.eventrrr.com/api/hit') =>
  Object.assign(new Request(url, { method: 'POST', headers: { 'user-agent': ua, 'cf-connecting-ip': ip, cookie } }), { cf: { country: 'MX' } });
const FROM = '2000-01-01T00:00:00.000Z';

test('views count one visitor per day and kind; bots, uncounted browsers and odd kinds handled', async () => {
  const DB = d1();
  await recordHit(DB, req(), { t: 'view', k: 'home', r: 'https://l.instagram.com/x?y=1' });
  await recordHit(DB, req(), { t: 'view', k: 'home', r: '' });
  await recordHit(DB, req('Mozilla/5.0 Chrome', '5.6.7.8'), { t: 'view', k: 'results', r: 'https://search.eventrrr.com/?when=today' });
  await recordHit(DB, req('Googlebot/2.1'), { t: 'view', k: 'home' });
  await recordHit(DB, req('Mozilla/5.0', '9.9.9.9', 'es_uncounted=1'), { t: 'view', k: 'home' });
  await recordHit(DB, req(), { t: 'view', k: '../etc' });
  const s = await gossipStats(DB, '7d', { countingFrom: FROM });
  assert.equal(s.tiles.visitors, 2);
  assert.equal(s.reach.resultVisitors, 1);
  assert.equal(s.reach.views, 4);
  assert.deepEqual(s.reach.sources.map((r) => r.ref).sort(), ['direct', 'instagram']);
  assert.ok(s.reach.byKind.find((r) => r.kind === 'other'));
  assert.equal(s.reach.countries[0].country, 'MX');
  const dump = JSON.stringify(DB.raw.prepare('SELECT * FROM gossip_visitor_days').all());
  assert.ok(!dump.includes('1.2.3.4') && !dump.includes('Safari'));
});

test('search labels: when, category, keyword matched or dropped, result count; never the keyword', () => {
  const r = { filters: { city: 'cdmx' }, results: [{}, {}], more: [{}], relaxed_by: [] };
  assert.deepEqual(searchFields({ browse: true, filters: { when: 'weekend', categories: ['Music'], text: null } }, r, 812),
    { city: 'cdmx', detail: 'weekend', cat: 'Music', kw: 0, results: 3, ms: 812 });
  const f = searchFields({ browse: true, filters: { from: '2026-12-12T00:00', categories: ['Music', 'Food & Drink'], text: 'zzz' } }, { ...r, relaxed_by: ['“zzz”'] }, 5);
  assert.equal(f.detail, 'custom'); assert.equal(f.cat, 'several'); assert.equal(f.kw, 2);
  assert.ok(!JSON.stringify(f).includes('zzz'));
  assert.equal(searchFields({ browse: true, filters: { when: 'today', text: 'roma' } }, r, 5).kw, 1);
});

test('path, tiles, searches tab and log come from activity', async () => {
  const DB = d1();
  const env = { GOSSIP_DB: DB };
  const a = req('Mozilla/5.0 A', '1.1.1.1'), b = req('Mozilla/5.0 B', '2.2.2.2'), c = req('Mozilla/5.0 C', '3.3.3.3');
  for (const x of [a, b, c]) await recordHit(DB, x, { t: 'view', k: 'home' });
  await logActivity(env, 'search', a, { city: 'cdmx', detail: 'weekend', cat: 'Music', kw: 0, results: 12, ms: 400 });
  await logActivity(env, 'search', a, { city: 'cdmx', detail: 'today', cat: '', kw: 2, results: 0, ms: 900 });
  await logActivity(env, 'search', b, { city: 'cdmx', detail: 'weekend', cat: 'Food & Drink', kw: 1, results: 4, ms: 600 });
  await logActivity(env, 'open', a);
  await logActivity(env, 'open', a);
  await logActivity(env, 'link', a);
  await logActivity(env, 'add', a);
  await logActivity(env, 'more', b);
  await logActivity(env, 'search', req('curl/8 bot'), { results: 1 });
  await logActivity(env, 'search', req('Mozilla/5.0', '7.7.7.7', 'es_uncounted=1'), { results: 1 });
  await recordHit(DB, a, { t: 'act', k: 'signin_opened' });
  await countRequest(env, 200); await countRequest(env, 502);

  const s = await gossipStats(DB, '7d', { countingFrom: FROM });
  assert.equal(s.tiles.visitors, 3);
  assert.equal(s.tiles.searches, 3);
  assert.equal(s.tiles.searchers, 2);
  assert.equal(s.tiles.opens, 2);
  assert.equal(s.tiles.openers, 1);
  assert.equal(s.tiles.adds, 1);
  assert.equal(s.tiles.links, 1);
  assert.deepEqual(s.path.map((p) => p.n), [3, 2, 1, 1, 1, 1]);
  assert.equal(s.searches.zero, 1);
  assert.equal(s.searches.kwUsed, 2);
  assert.equal(s.searches.kwDropped, 1);
  assert.equal(s.searches.mores, 1);
  assert.equal(s.searches.byWhen[0].when, 'weekend');
  assert.equal(s.searches.byWhen[0].n, 2);
  assert.ok(s.searches.byCat.find((x) => x.cat === 'food & drink'));
  assert.equal(s.searches.byCat.find((x) => x.cat === '').zero, 1);
  assert.equal(s.speed.search.p50, 600);
  assert.equal(s.speed.api.total, 2); assert.equal(s.speed.api.errors, 1);
  assert.equal(s.series.at(-1).searches, 3);
  assert.equal(s.log[0].kind, 'more');
  assert.ok(!s.log.some((r) => r.kind === 'signin_opened'));
});

test('counting date hides earlier rows', async () => {
  const DB = d1();
  DB.raw.prepare("INSERT INTO gossip_activity (at, kind, vid, results) VALUES ('2026-12-10T10:00:00.000Z', 'search', 'x', 3)").run();
  const s = await gossipStats(DB, 'all', { countingFrom: '2026-12-11T18:00:00.000Z', now: Date.parse('2026-12-12T00:00:00Z') });
  assert.equal(s.tiles.searches, 0);
  assert.equal(s.series.length, 2);
});

test('vitals histograms give p75 and good share', async () => {
  const DB = d1();
  for (const lcp of [1200, 1800, 2200, 5000]) await recordHit(DB, req(), { t: 'vitals', k: 'home', lcp, cls: 0.02, inp: 120 });
  const s = await gossipStats(DB, '7d', { countingFrom: FROM });
  assert.equal(s.speed.lcp.n, 4);
  assert.equal(s.speed.lcp.good, 0.75);
  assert.equal(s.speed.lcp.p75, 2300);
});

test('refHost drops our own host and groups big referrers', () => {
  const r = req();
  assert.equal(refHost('https://search.eventrrr.com/x', r), '');
  assert.equal(refHost('https://wa.me/123', r), 'whatsapp');
  assert.equal(refHost('https://www.google.com.mx/', r), 'google');
  assert.equal(refHost('https://eventrrr.com/c/x', r), 'eventrrr.com');
  assert.equal(refHost('not a url', r), '');
});

test('the Gossip host refuses anyone without an Access token, and never serves the site', async () => {
  const env = { GOSSIP_DB: d1() };
  const res = await serveGossip(new Request(`https://${GOSSIP_HOST}/`), env);
  assert.equal(res.status, 403);
  const stats = await serveGossip(new Request(`https://${GOSSIP_HOST}/stats?range=7d`, { headers: { 'cf-access-jwt-assertion': 'a.b.c' } }), env);
  assert.equal(stats.status, 403);
  let nextCalled = false;
  const mw = await middleware({ request: new Request(`https://${GOSSIP_HOST}/index.html`), env, next: async () => { nextCalled = true; return new Response('site'); }, waitUntil: () => {} });
  assert.equal(mw.status, 403);
  assert.equal(nextCalled, false);
});

test('the site host passes through and counts /api answers, not the beacon', async () => {
  const DB = d1();
  const env = { GOSSIP_DB: DB };
  const waits = [];
  const run = (path, status) => middleware({ request: new Request(`https://search.eventrrr.com${path}`), env, next: async () => new Response(status === 204 ? null : 'x', { status }), waitUntil: (p) => waits.push(p) });
  assert.equal((await run('/', 200)).status, 200);
  await run('/api/search', 200); await run('/api/meta', 500); await run('/api/hit', 204);
  await Promise.all(waits);
  const s = await gossipStats(DB, '7d', { countingFrom: FROM });
  assert.equal(s.speed.api.total, 2);
  assert.equal(s.speed.api.errors, 1);
});

test('/count shows the state and flips the cookie', async () => {
  const on = countPage(new Request('https://search.eventrrr.com/count'));
  assert.match(await on.text(), /is <span class="s">counted/);
  const off = countPage(new Request('https://search.eventrrr.com/count?set=off'));
  assert.equal(off.status, 303);
  assert.match(off.headers.get('set-cookie'), /^es_uncounted=1;.*Max-Age=\d+/);
  const page = countPage(new Request('https://search.eventrrr.com/count', { headers: { cookie: 'es_uncounted=1' } }));
  assert.match(await page.text(), /not counted/);
  assert.match(countPage(new Request('https://search.eventrrr.com/count?set=on')).headers.get('set-cookie'), /Max-Age=0/);
});

test('dashboard page is the built HTML and reads /stats', () => {
  assert.match(dashHtml, /<title>Gossip \| Eventrrr Search<\/title>/);
  assert.match(dashHtml, /fetch\(`\/stats\?range=/);
  assert.equal(dashHtml, readFileSync(new URL('../gossip/dashboard.html', import.meta.url), 'utf8'));
});
