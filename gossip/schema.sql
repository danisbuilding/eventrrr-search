-- Gossip for Eventrrr Search (gossip-eventrrr-search.danisbuilding.cc): the owner's usage counts.
-- D1 database eventrrr-search-gossip (a1d6581a-2f15-46f4-83fe-940ed3b3d648), bound as GOSSIP_DB.
-- Only counts, page kinds, short labels (a category, a "when", a city slug) and hashed visitor ids:
-- never keywords, event titles, IP addresses or account details.

CREATE TABLE IF NOT EXISTS gossip_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);

-- One row per visitor per day per kind of page. vid = first 8 bytes of
-- SHA-256(salt | IP | user agent); the salt stays in gossip_meta.
CREATE TABLE IF NOT EXISTS gossip_visitor_days (
  day TEXT NOT NULL, vid TEXT NOT NULL,
  kind TEXT NOT NULL,   -- home | results | legal | other
  country TEXT,
  PRIMARY KEY (day, vid, kind)
) WITHOUT ROWID;

-- Page views per day, kind and referring domain ('' = direct).
CREATE TABLE IF NOT EXISTS gossip_page_views (
  day TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '', n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, ref)
) WITHOUT ROWID;

-- Core Web Vitals as daily histograms per page kind.
CREATE TABLE IF NOT EXISTS gossip_vitals (
  day TEXT NOT NULL, kind TEXT NOT NULL, metric TEXT NOT NULL, b INTEGER NOT NULL, n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, metric, b)
) WITHOUT ROWID;

-- API answers per day, and 5xx errors.
CREATE TABLE IF NOT EXISTS gossip_api_daily (
  day TEXT PRIMARY KEY, total INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0
);

-- One row per thing that happened: search | open | add | link | more | signin_opened.
-- detail: a short label (search: the "when" pick; open/add/link: nothing). cat: the first category
-- picked ('' = all). results: how many events came back (search only). ms: how long it took.
CREATE TABLE IF NOT EXISTS gossip_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL, kind TEXT NOT NULL, vid TEXT,
  city TEXT, detail TEXT, cat TEXT, kw INTEGER, results INTEGER, ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_gossip_activity_at ON gossip_activity(at);
CREATE INDEX IF NOT EXISTS idx_gossip_activity_kind ON gossip_activity(kind, at);

-- Calls from AI agents through search.eventrrr.com/mcp (JBond), per day, tool and outcome.
-- Counts and time only: never what was searched for, results or addresses. Kept apart from gossip_activity,
-- so the figures about people stay about people.
CREATE TABLE IF NOT EXISTS agent_calls (
  day  TEXT NOT NULL,          -- YYYY-MM-DD, UTC
  tool TEXT NOT NULL,          -- list_public_events | list_cities
  ok   INTEGER NOT NULL,       -- 1 = succeeded, 0 = returned an error
  n    INTEGER NOT NULL DEFAULT 0,
  ms   INTEGER NOT NULL DEFAULT 0,  -- summed handler time
  PRIMARY KEY (day, tool, ok)
) WITHOUT ROWID;
