// The MCP server at /mcp: protocol basics, both tools, and what must never leave. Scout IQ is mocked; Gossip's
// database is a real SQLite with gossip/schema.sql.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { gossipStats } from '../lib/gossip.js';
import { onRequest as mcp, pickCity, pickWhen, searchLink, eventFields, tools } from '../functions/mcp.js';
import { CATEGORIES } from '../lib/parse.js';

const TZ = 'America/Mexico_City';
const META = {
  cities: [
    { slug: 'cdmx', name: 'Mexico City', status: 'live', timezone: TZ, currency: 'MXN', upcoming: 55 },
    { slug: 'nyc', name: 'New York', status: 'soon', timezone: 'America/New_York' },
  ],
  profiles: [{ slug: 'dates', name: 'Date Night' }], updated_at: '2026-12-14T20:01:34Z',
};
const row = (o = {}) => ({
  key: 'k1', occurrence_kind: 'single', title: 'Los Panchos', title_original: 'Los Panchos', description: 'Free concert.',
  starts_at: '2026-12-18T02:30:00Z', ends_at: null, all_day: false, timezone: TZ, ongoing: false,
  venue: 'Zócalo', address: null, neighborhood: 'Centro', price_text: 'Free entry', price_min: 0, price_max: null, currency: 'MXN',
  is_free: true, url: 'https://example.com/panchos', category: 'Music', tier: 'top', rank: 315, match: 0, ...o,
});

let calls, rows;
const realFetch = globalThis.fetch;
beforeEach(() => {
  calls = []; rows = () => [row()];
  globalThis.fetch = async (url, init) => {
    const fn = String(url).split('/rpc/')[1];
    const body = JSON.parse(init.body);
    calls.push({ fn, body });
    return Response.json(fn === 'search_meta' ? META : fn === 'search_events_v3' ? rows(body.params) : null);
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../gossip/schema.sql', import.meta.url), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => db.prepare(sql).run(...args),
  });
  return { prepare: (sql) => stmt(sql), raw: db };
}
let ip = 0;
function agent(env = {}) {
  const addr = `10.0.0.${++ip}`;
  const post = async (payload, headers = {}) => {
    const res = await mcp({
      request: new Request('https://search.eventrrr.com/mcp', {
        method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': addr, ...headers },
        body: typeof payload === 'string' ? payload : JSON.stringify(payload),
      }),
      env: { SCOUT_IQ_URL: 'https://iq.test', SCOUT_IQ_PUBLISHABLE_KEY: 'pk', ...env },
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const rpc = (method, params) => post({ jsonrpc: '2.0', id: 1, method, params });
  const call = async (name, args = {}) => {
    const r = (await rpc('tools/call', { name, arguments: args })).body.result;
    return { ...r, data: r.structuredContent, text: r.content[0].text };
  };
  return { post, rpc, call };
}
const asked = () => calls.filter((c) => c.fn === 'search_events_v3').map((c) => c.body.params);

test('initialize, tools/list, ping, notifications and refusals', async () => {
  const a = agent();
  const init = (await a.rpc('initialize', { protocolVersion: '2025-06-18' })).body.result;
  assert.equal(init.serverInfo.name, 'eventrrr-search');
  assert.equal(init.protocolVersion, '2025-06-18');
  const list = (await a.rpc('tools/list')).body.result.tools;
  assert.deepEqual(list.map((t) => t.name), ['list_public_events', 'list_cities']);
  for (const t of list) { assert.equal(t.annotations.readOnlyHint, true); assert.equal(t.handler, undefined); }
  assert.deepEqual((await a.rpc('ping')).body.result, {});
  assert.equal((await a.post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  assert.equal((await a.rpc('resources/list')).body.error.code, -32601);
  assert.equal((await a.post('{nope')).body.error.code, -32700);
  assert.equal((await a.rpc('tools/call', { name: 'nope' })).body.error.code, -32602);
  assert.equal((await a.post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await mcp({ request: new Request('https://search.eventrrr.com/mcp'), env: {} })).status, 405);
});

test('a plain call returns events, with no score, rank or internal key', async () => {
  const r = await agent().call('list_public_events');
  assert.equal(r.isError, false);
  assert.equal(r.data.city, 'Mexico City');
  assert.equal(r.data.total, 1);
  assert.deepEqual(r.data.events[0], {
    title: 'Los Panchos', when: 'Thu, Dec 17, 8:30 PM', starts: '2026-12-17T20:30', venue: 'Zócalo', neighborhood: 'Centro',
    price: 'Free', category: 'Music', description: 'Free concert.', listing_url: 'https://example.com/panchos',
  });
  assert.equal(r.data.search_link, 'https://search.eventrrr.com/');
  assert.ok(!/"(tier|rank|match|key|score)"/.test(r.text));
  assert.deepEqual(JSON.parse(r.text), r.data);
});

test('filters reach Scout IQ as the page sends them, and the link carries them back', async () => {
  const r = await agent().call('list_public_events', {
    when: 'weekend', categories: ['music', 'Food & Drink'], keyword: 'jazz', price: 'free', time_of_day: ['evening'],
    setting: 'outdoor', kid_friendly: true, include_ongoing: true,
  });
  const p = asked()[0];
  assert.deepEqual([p.city, p.categories, p.text, p.free, p.times, p.outdoor, p.indoor, p.kids],
    ['cdmx', ['Music', 'Food & Drink'], 'jazz', true, ['evening'], true, false, true]);
  const u = new URL(r.data.search_link).searchParams;
  assert.deepEqual(u.getAll('what'), ['Music', 'Food & Drink']);
  assert.deepEqual(['when', 'kw', 'price', 'time', 'setting', 'kids', 'ongoing'].map((k) => u.get(k)),
    ['weekend', 'jazz', 'free', 'evening', 'outdoor', '1', 'show']);
});

test('nothing an agent reads before searching ties the app to one city', async () => {
  const a = agent();
  const seen = JSON.stringify([(await a.rpc('initialize', {})).body, (await a.rpc('tools/list')).body]);
  assert.ok(!/mexico|cdmx|roma\b/i.test(seen));
});

test('the category list in the tool is the one search accepts', () => {
  assert.deepEqual(tools[0].inputSchema.properties.categories.items.enum, CATEGORIES);
});

test('ongoing events are left out by default', async () => {
  rows = () => [row(), row({ title: 'Helen', ongoing: true, starts_at: '2026-10-16T06:00:00Z', ends_at: '2027-02-08T05:59:00Z', all_day: true })];
  assert.deepEqual((await agent().call('list_public_events')).data.events.map((e) => e.title), ['Los Panchos']);
  const both = (await agent().call('list_public_events', { include_ongoing: true })).data.events;
  assert.equal(both[1].when, 'Oct 16, 2026 to Feb 7, 2027');
  assert.equal(both[1].ongoing, true);
});

test('a city that is not live is refused, never answered with Mexico City', async () => {
  const r = await agent().call('list_public_events', { city: 'New York' });
  assert.equal(r.isError, true);
  assert.match(r.text, /doesn't cover New York yet\. It covers: Mexico City\./);
  assert.equal(asked().length, 0);
  for (const c of ['CDMX', 'mexico city', 'Ciudad de México', '', undefined]) assert.equal(pickCity(c, META).slug, 'cdmx');
});

test('dates: one day, a range, the past, reversed and impossible', () => {
  const today = '2026-12-17';
  assert.deepEqual(pickWhen({ from: '2026-12-20' }, today), { when: 'custom', from: '2026-12-20', to: '2026-12-20' });
  assert.deepEqual(pickWhen({ to: '2026-12-20' }, today), { when: 'custom', from: today, to: '2026-12-20' });
  assert.deepEqual(pickWhen({ from: '2026-12-01', to: '2026-12-20' }, today), { when: 'custom', from: today, to: '2026-12-20' });
  assert.deepEqual(pickWhen({ when: 'tonight' }, today), { when: 'tonight' });
  assert.deepEqual(pickWhen({}, today), { when: 'any' });
  assert.throws(() => pickWhen({ from: '2026-12-01' }, today), /have passed/);
  assert.throws(() => pickWhen({ from: '2026-12-20', to: '2026-12-18' }, today), /before the from date/);
  assert.throws(() => pickWhen({ from: '2027-02-31' }, today), /real date/);
  assert.throws(() => pickWhen({ from: 'next friday' }, today), /YYYY-MM-DD/);
});

test('an unknown category is an error, not an unfiltered list', async () => {
  const r = await agent().call('list_public_events', { categories: ['Sports'] });
  assert.equal(r.isError, true);
  assert.match(r.text, /Unknown category: Sports.*Wellness & Sport/);
  assert.match((await agent().call('list_public_events', { when: 'someday' })).text, /must be one of/);
});

test('a keyword that matches nothing is reported, and so is an empty answer', async () => {
  rows = (p) => (p.text ? [] : [row()]);
  const r = await agent().call('list_public_events', { keyword: 'zzzz' });
  assert.match(r.data.note, /Nothing matched the keyword “zzzz”/);
  rows = () => [];
  const none = await agent().call('list_public_events');
  assert.equal(none.data.total, 0);
  assert.match(none.data.note, /No events match.*include_ongoing/);
});

test('pages cover everything once', async () => {
  const words = ['alfa', 'bravo', 'charlie', 'delta', 'echo1'];
  rows = () => words.map((w) => row({ title: w }));
  const a = agent();
  const got = [];
  for (const page of [1, 2, 3]) {
    const { data } = await a.call('list_public_events', { limit: 2, page });
    assert.equal(data.total, 5); assert.equal(data.pages, 3);
    got.push(...data.events.map((e) => e.title));
  }
  assert.deepEqual(got, words);
  assert.match((await a.call('list_public_events', { limit: 2, page: 9 })).data.note, /no page 9/);
});

test('missing times, prices and odd links are said plainly or left out', () => {
  const e = eventFields(row({ all_day: true, starts_at: '2026-12-18T06:00:00Z', is_free: false, price_text: 'See the listing for prices', price_min: 744, url: 'javascript:alert(1)', description: 'x'.repeat(900) }));
  assert.equal(e.when, 'Fri, Dec 18 (no start time listed)');
  assert.equal(e.starts, '2026-12-18');
  assert.equal(e.price, 'From 744 MXN');
  assert.equal(e.listing_url, undefined);
  assert.equal(e.description.length, 320);
  assert.equal(eventFields(row({ is_free: false, price_text: null, price_min: null })).price, 'Not listed');
});

test('list_cities separates live from coming soon', async () => {
  const { data } = await agent().call('list_cities');
  assert.deepEqual(data.cities, [{ name: 'Mexico City', upcoming_events: 55, timezone: TZ }]);
  assert.deepEqual(data.coming_soon, ['New York']);
});

test('calls are counted for Gossip without what was asked, and kept out of people\'s figures', async () => {
  const DB = d1();
  const a = agent({ GOSSIP_DB: DB });
  await a.call('list_public_events', { keyword: 'secretword' });
  await a.call('list_public_events', { city: 'Paris' });
  await a.call('list_cities');
  const s = await gossipStats(DB, '7d', { countingFrom: '2000-01-01T00:00:00.000Z' });
  assert.deepEqual([s.agents.calls, s.agents.errors], [3, 1]);
  assert.deepEqual(s.agents.byTool.map((r) => [r.tool, r.n, r.errors]), [['list_public_events', 2, 1], ['list_cities', 1, 0]]);
  assert.equal(s.tiles.searches, 0);
  const dump = JSON.stringify(DB.raw.prepare('SELECT * FROM agent_calls').all());
  assert.ok(!/secretword|Paris|10\.0\.0/.test(dump));
  assert.ok(!calls.some((c) => c.fn === 'log_search'));
});

test('a failing counter never fails the call; a failing database gives one plain sentence', async () => {
  const bad = { prepare() { throw new Error('no such table'); } };
  assert.equal((await agent({ GOSSIP_DB: bad }).call('list_public_events')).isError, false);
  rows = () => { throw new Error('scout-iq 500 secret detail'); };
  const r = await agent().call('list_public_events');
  assert.equal(r.isError, true);
  assert.equal(r.text, 'Something went wrong on our side. Try again in a minute.');
});

test('agents have their own limit', async () => {
  const a = agent();
  let last;
  for (let i = 0; i < 121; i++) last = await a.call('list_cities');
  assert.match(last.text, /Too many searches/);
});

test('searchLink writes custom dates and a non-default city', () => {
  const f = { when: 'custom', from: '2026-12-24', to: '2026-12-26', cats: [], keyword: '', price: '', times: [], setting: '', kids: false, ongoing: false };
  assert.equal(searchLink('https://search.eventrrr.com', f, 'nyc', 'cdmx'), 'https://search.eventrrr.com/?when=custom&from=2026-12-24&to=2026-12-26&city=nyc');
});
