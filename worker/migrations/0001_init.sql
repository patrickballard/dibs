-- Dibs schema (Cloudflare D1 / SQLite)

CREATE TABLE users (
  address     TEXT PRIMARY KEY,           -- Solana wallet address, proven by Sign In With Solana
  created_at  INTEGER NOT NULL,
  handle      TEXT,                       -- .skr name or short address, shown on leaderboards
  push_token  TEXT,
  sgt_mint    TEXT UNIQUE                 -- Seeker Genesis Token mint: one Genesis Cup seat per device
);

CREATE TABLE nonces (
  nonce       TEXT PRIMARY KEY,
  created_at  INTEGER NOT NULL,
  used        INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE slates (
  id           TEXT PRIMARY KEY,          -- UTC date, e.g. 2026-12-10
  status       TEXT NOT NULL,             -- building | ready | failed
  built_at     INTEGER NOT NULL,
  window_start INTEGER NOT NULL,          -- replay window (unix seconds)
  window_end   INTEGER NOT NULL,
  candidates   TEXT,                      -- JSON, discovery output
  cards        TEXT,                      -- JSON array of cards (with replay data, never sent before lock)
  rejected     TEXT,                      -- JSON reason counts, shown in the app for transparency
  calls        INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE matches (
  id           TEXT PRIMARY KEY,
  mode         TEXT NOT NULL,             -- replay | live
  slate_id     TEXT NOT NULL,
  address      TEXT NOT NULL,
  opponent     TEXT NOT NULL,             -- bot id
  first        TEXT NOT NULL,             -- 'you' | 'bot': who picks first
  created_at   INTEGER NOT NULL,
  status       TEXT NOT NULL,             -- drafting | lockable | live | settled
  you_picks    TEXT NOT NULL DEFAULT '[]',
  bot_picks    TEXT NOT NULL DEFAULT '[]',
  lineup_hash  TEXT,
  lock_sig     TEXT,                      -- devnet memo transaction signature
  locked_at    INTEGER,
  window_start INTEGER,
  window_end   INTEGER,
  start_prices TEXT,                      -- JSON {address: median}
  result       TEXT,                      -- JSON settlement receipt
  you_score    REAL,
  outcome      TEXT
);
CREATE INDEX matches_by_user ON matches(address, created_at);
CREATE INDEX matches_board ON matches(slate_id, mode, status, you_score);
CREATE INDEX matches_live ON matches(status, window_end);

CREATE TABLE prices (
  address     TEXT PRIMARY KEY,
  price       REAL NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE kv (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
