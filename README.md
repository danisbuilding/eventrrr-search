# Eventrrr Search

**search.eventrrr.com** — pick When and What (Eventrrr's categories), optionally More filters and a small keyword,
and see every matching event from Scout IQ by day; tap + to save one to your Eventrrr calendar. Plan: [Eventrrr Search: Build Plan v1](https://claude.ai/artifact/B8enfEDcQm5J1U8ACriZua).

| Part | Where |
| --- | --- |
| Screens | `public/` (plain HTML/CSS/JS, no build step) |
| Search API | `functions/api/search.js` → `lib/` (Cloudflare Pages Functions) |
| Event data | Scout IQ Supabase, via `supabase/search.sql` (`search_events`, `search_meta`, query log) |
| AI agents | `functions/mcp.js` → `lib/jbond.js` + `lib/search.js`, at search.eventrrr.com/mcp |
| Saving | Eventrrr Supabase, via `add_from_search` (see `docs/bolt-add-from-search-prompt.md`) |
| Deploy | `.github/workflows/deploy.yml` on every push to `main` |
| Nightly check | `.github/workflows/check.yml` |

## Everyday changes (no Claude needed)

| Task | How |
| --- | --- |
| Change the headlines | Edit `public/config/headlines.json` on github.com → Commit. Live in about a minute. |
| New city | In Scout IQ: `update cities set search_status = 'soon' where slug = 'nyc';` lists it as "Coming soon" in the city menu; `'live'` makes it selectable (it needs Scout sweeping it first). New York, Dallas and Lisbon are prepared as `hidden`. See `supabase/cities.sql`. |
| Turn on saving | After the Bolt prompt has run, set `savingEnabled: true` in `public/config.js`. |
| Rotate a key | Update the GitHub secret, then Actions → deploy → Run workflow. |
| Change the parsing model | `OPENAI_MODEL` in `wrangler.toml`. |

## Gossip (usage counts)

**gossip-eventrrr-search.danisbuilding.cc**, behind the Cloudflare Access app "Gossip danisbuilding + Center" (DP only).
Tabs: Overview, Searches, Reach, Speed, Log. Gossip Center reads the same database for its Eventrrr Search tile.

| Part | Where |
| --- | --- |
| Database | D1 `eventrrr-search-gossip`, bound as `GOSSIP_DB` in `wrangler.toml`; tables in `gossip/schema.sql` |
| Collection | `public/g.js` → `/api/hit` (views, sign-in opens, Web Vitals); `/api/search` and `/api/log` file each search and open/add/link/more; `functions/_middleware.js` counts /api answers |
| Dashboard | `gossip/dashboard.html` → `node tools/build-gossip-page.mjs` → `lib/gossip-page.js`; figures in `lib/gossip.js` (`gossipStats`) |
| Host split | `functions/_middleware.js`: the Gossip host serves only the dashboard and `/stats`, after checking the Access token |
| Leave a browser out | search.eventrrr.com/count sets the `es_uncounted` cookie. Test mode (`?test=1`) and bots are never counted |
| Counting date | `COUNTING_FROM` in `lib/gossip.js`; keep danisbuilding-site `lib/eventrrr-search.js` in step |

Stored: hashed visitor ids, page kinds, referring site, country, and per search only labels (when, first category, city,
keyword used / matched nothing, result count, time). Never keywords, titles, IPs or account details.

## For AI agents (MCP)

`https://search.eventrrr.com/mcp` is a remote MCP server, so a person's AI agent can look for events without opening the
site. It's a JBond instance ([house rules](https://claude.ai/artifact/SPqD5eJraZ7twxzd1K1JDs)). To use it in Claude, add
the URL as a custom connector; there's no sign-in.

| Tool | What it does |
| --- | --- |
| `list_public_events` | The page's own filters (when or dates, categories, keyword, price, time of day, setting, kids, ongoing, city), up to 50 events a page, and `search_link`, which opens the same search on the site |
| `list_cities` | Cities covered, cities coming soon, and when listings were last updated |

- `lib/jbond.js` is the shared core, copied unchanged from danisbuilding/bringest. App code lives only in `functions/mcp.js`.
- Both tools are read-only and go through `search()` in `lib/search.js`, so a filter change there reaches agents too. A new
  filter on the page also needs adding to the tool and to `searchLink`.
- A city that isn't live is refused, rather than falling back to Mexico City. Setting `cities.search_status` to `live`
  opens it to agents with no code change, but the descriptions in `functions/mcp.js` name Mexico City: update them then.
- Own throttle bucket (120 a minute per address). Agents' searches aren't written to the query log.
- Each call is counted in `agent_calls` (day, tool, outcome, count, time). Gossip shows them on the Searches tab,
  separate from people's searches.
- Saving isn't offered: it needs an Eventrrr login.

## Legal pages

`public/terms.html`, `public/privacy.html`, `public/cookies.html` → search.eventrrr.com/terms, /privacy, /cookies, linked from
the footer of every page. Operator: LVT8 Technical LLC. Contacts: support@, privacy@ (privacy and cookies), terms@ eventrrr.com.
If what Search stores changes (a new local-storage key, a new provider, analytics), update privacy.html and cookies.html.
Search activity is kept 12 months (`supabase/retention.sql`).

## Live check (nightly)

`tests/live/check.mjs` tests the live site the way the Agent Test Protocol v2 does, minus the judgment calls: every
result of 20 filter combinations against the filter rules (written independently of `lib/`), keyword matching and
the no-match note, the page on a phone (390×844) and desktop (1440×900), and speed. `.github/workflows/check.yml`
runs it at 07:17 Mexico City and on demand; the report is the body of the GitHub issue "Search live check", and
screenshots are the run's artifact. Locally: `CHROME_PATH=/usr/bin/google-chrome node tests/live/check.mjs`.

## How it finds events (filter-first since 2026-11-12)

The page sends the picked filters (`browse: true`); no AI reads anything. Every match is shown: dated events by day,
ongoing ones under "Also on". A keyword matches titles (English and original), venues, neighborhoods and descriptions;
if the whole keyword matches nothing, any of its 4+-letter words will do, and if that fails too it's dropped with a note
and the other filters still apply. The state lives in the URL (`?when=weekend&what=Music&kw=roma&price=free&time=evening
&setting=indoor&kids=1&ongoing=show`; ongoing events are hidden unless `ongoing=show`). Old `?q=` links are read with the keyword rules (no AI) and turned into filters.

The sentence-reading path (OpenAI parser, embeddings, relaxation) is still in `lib/search.js` and `lib/parse.js` but the
page no longer calls it; a request with `q` and no `filters` still uses it.

## How ranking works (sentence path)

`search_events` scores each event with the profile that matches the question (else its best profile score):
3+ first, 2s fill the first screen up to 10 events, unscored and "can't tell" events sit behind "Show more",
1s and reviewer-marked duplicates never appear. The browser never receives a score.

If OpenAI is down or slow (4 s), a keyword parser takes over, so search keeps working.

## When something breaks

1. Actions tab: did `deploy` or `check` fail? The log says which step.
2. Status pages: [Cloudflare](https://www.cloudflarestatus.com), [Supabase](https://status.supabase.com), [OpenAI](https://status.openai.com).
3. Roll back: Cloudflare → Workers & Pages → eventrrr-search → Deployments → pick the last good one → Rollback.
4. Scout IQ paused? It shouldn't (Scout's weekly keepalive), but Supabase → project → Restore brings it back.

## Local development

```
npm install
printf 'SCOUT_IQ_URL=https://tlwyhxvytmhpcgrismsz.supabase.co\nSCOUT_IQ_PUBLISHABLE_KEY=sb_publishable_…\n' > .dev.vars
npm run dev     # http://localhost:8788
npm test
```
