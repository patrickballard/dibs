// Dibs API (Cloudflare Worker). The app talks only to this; the CoinGecko key never leaves here.

import { Hono } from 'hono';
import { ATTRIBUTION, CoinGecko } from './coingecko.ts';
import { BOTS, lineupHash, runBot, validateYourPick, whoseTurn, type Side } from './draft.ts';
import { issueSession, newNonce, readSession, verifySiws, NONCE_TTL_SECONDS } from './auth.ts';
import { decide, medianCloseAt, racePath, scorePick, type PickResult } from './scoring.ts';
import { CANDIDATES, DISCOVERY_PAGES, FLOORS, SLATE_SIZE, cardFromInfo, fillHistory, parseCandidates, passesFloors, replayWindow, slateId, type Candidate, type Card } from './slate.ts';
import { buildLockTx, explorerUrl, memoText, verifyLockTx } from './solana.ts';

export interface Env {
  DB: D1Database;
  COINGECKO_API_KEY: string;
  SESSION_SECRET: string;
  SPONSOR_SECRET: string; // base64 of the 64-byte devnet fee-payer keypair
}

type Vars = { address: string };
const app = new Hono<{ Bindings: Env; Variables: Vars }>();
const now = () => Math.floor(Date.now() / 1000);

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: err.message || 'Something went wrong on our side. Try again.' }, 500);
});

app.get('/health', (c) => c.json({ ok: true, time: now() }));

// ---------- auth ----------

app.get('/auth/nonce', async (c) => {
  const nonce = newNonce();
  await c.env.DB.prepare('INSERT INTO nonces (nonce, created_at) VALUES (?, ?)').bind(nonce, now()).run();
  return c.json({ nonce, domain: 'dibs', statement: 'Sign in to Dibs. This is free and does not move any funds.' });
});

app.post('/auth/verify', async (c) => {
  const body = await c.req.json<{ address: string; signedMessage: string; signature: string }>();
  const res = await verifySiws(body, async (nonce) => {
    const row = await c.env.DB.prepare('UPDATE nonces SET used = 1 WHERE nonce = ? AND used = 0 AND created_at > ? RETURNING nonce')
      .bind(nonce, now() - NONCE_TTL_SECONDS)
      .first();
    return !!row;
  });
  if (!res.ok) return c.json({ error: res.error }, 401);
  await c.env.DB.prepare('INSERT INTO users (address, created_at, handle) VALUES (?, ?, ?) ON CONFLICT(address) DO NOTHING')
    .bind(res.address, now(), `${res.address.slice(0, 4)}…${res.address.slice(-4)}`)
    .run();
  return c.json({ token: await issueSession(c.env.SESSION_SECRET, res.address), address: res.address });
});

const authed = async (c: any, next: any) => {
  const token = (c.req.header('authorization') ?? '').replace(/^Bearer /, '');
  const address = await readSession(c.env.SESSION_SECRET, token);
  if (!address) return c.json({ error: 'Sign in again to continue.' }, 401);
  c.set('address', address);
  await next();
};

// ---------- slate ----------

async function loadSlate(db: D1Database, id: string) {
  return db.prepare('SELECT * FROM slates WHERE id = ?').bind(id).first<any>();
}

/** The card as the player sees it before locking: no replay data, nothing from the hidden window. */
function publicCard(card: Card) {
  const { replay, ...rest } = card;
  return rest;
}

app.get('/slate/today', async (c) => {
  const slate = await currentSlate(c.env.DB);
  if (!slate) return c.json({ status: 'building', message: 'Today’s slate is being scouted. Check back in a minute.' }, 503);
  const cards: Card[] = JSON.parse(slate.cards);
  return c.json({
    id: slate.id,
    windowStart: slate.window_start,
    windowEnd: slate.window_end,
    builtAt: slate.built_at,
    floors: FLOORS,
    rejected: JSON.parse(slate.rejected ?? '{}'),
    cards: cards.map(publicCard),
    bots: BOTS,
    attribution: ATTRIBUTION,
  });
});

async function currentSlate(db: D1Database) {
  return db.prepare("SELECT * FROM slates WHERE status = 'ready' ORDER BY id DESC LIMIT 1").first<any>();
}

// ---------- matches ----------

function seededFirst(id: string): Side {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return h & 1 ? 'you' : 'bot';
}

async function matchView(env: Env, m: any) {
  const slate = await loadSlate(env.DB, m.slate_id);
  const cards: Card[] = JSON.parse(slate.cards);
  const you: string[] = JSON.parse(m.you_picks);
  const bot: string[] = JSON.parse(m.bot_picks);
  const view: any = {
    id: m.id,
    mode: m.mode,
    slateId: m.slate_id,
    status: m.status,
    first: m.first,
    turn: m.status === 'drafting' ? whoseTurn(m.first, you.length, bot.length) : null,
    opponent: BOTS.find((b) => b.id === m.opponent),
    youPicks: you,
    botPicks: bot,
    cards: cards.map(publicCard),
    lock: m.lock_sig ? { signature: m.lock_sig, explorer: explorerUrl(m.lock_sig), lineupHash: m.lineup_hash, lockedAt: m.locked_at } : null,
    window: m.window_start ? { start: m.window_start, end: m.window_end } : null,
    result: m.result ? JSON.parse(m.result) : null,
    attribution: ATTRIBUTION,
  };
  if (m.status === 'live') view.live = await liveScores(env, m);
  return view;
}

app.post('/matches', authed, async (c) => {
  const { mode = 'replay', opponent = 'dan' } = await c.req.json<{ mode?: string; opponent?: string }>().catch(() => ({}) as any);
  if (!['replay', 'sprint', 'live'].includes(mode)) return c.json({ error: 'Unknown match type.' }, 400);
  if (!BOTS.some((b) => b.id === opponent)) return c.json({ error: 'Unknown opponent.' }, 400);
  const slate = await currentSlate(c.env.DB);
  if (!slate) return c.json({ error: 'Today’s slate is still being scouted. Try again in a minute.' }, 503);
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const first = seededFirst(id);
  const cards: Card[] = JSON.parse(slate.cards);
  const bot = runBot(opponent, first, cards, [], [], id);
  await c.env.DB.prepare(
    'INSERT INTO matches (id, mode, slate_id, address, opponent, first, created_at, status, you_picks, bot_picks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, mode, slate.id, c.get('address'), opponent, first, now(), 'drafting', '[]', JSON.stringify(bot))
    .run();
  const m = await c.env.DB.prepare('SELECT * FROM matches WHERE id = ?').bind(id).first();
  return c.json(await matchView(c.env, m));
});

async function ownMatch(c: any) {
  const m = await c.env.DB.prepare('SELECT * FROM matches WHERE id = ?').bind(c.req.param('id')).first();
  if (!m) return { error: c.json({ error: 'Match not found.' }, 404) };
  if (m.address !== c.get('address')) return { error: c.json({ error: 'That match belongs to another wallet.' }, 403) };
  return { m };
}

app.get('/matches/:id', authed, async (c) => {
  const { m, error } = await ownMatch(c);
  if (error) return error;
  return c.json(await matchView(c.env, m));
});

app.post('/matches/:id/pick', authed, async (c) => {
  const { m, error } = await ownMatch(c);
  if (error) return error;
  if (m.status !== 'drafting') return c.json({ error: 'The draft is already over.' }, 409);
  const { address } = await c.req.json<{ address: string }>();
  const slate = await loadSlate(c.env.DB, m.slate_id);
  const cards: Card[] = JSON.parse(slate.cards);
  const you: string[] = JSON.parse(m.you_picks);
  let bot: string[] = JSON.parse(m.bot_picks);
  const problem = validateYourPick(m.first, cards, you, bot, address);
  if (problem) return c.json({ error: problem }, 409);
  you.push(address);
  bot = runBot(m.opponent, m.first, cards, you, bot, m.id);
  const done = whoseTurn(m.first, you.length, bot.length) === null;
  await c.env.DB.prepare('UPDATE matches SET you_picks = ?, bot_picks = ?, status = ? WHERE id = ?')
    .bind(JSON.stringify(you), JSON.stringify(bot), done ? 'lockable' : 'drafting', m.id)
    .run();
  return c.json(await matchView(c.env, { ...m, you_picks: JSON.stringify(you), bot_picks: JSON.stringify(bot), status: done ? 'lockable' : 'drafting' }));
});

app.post('/matches/:id/lock', authed, async (c) => {
  const { m, error } = await ownMatch(c);
  if (error) return error;
  if (m.status !== 'lockable') return c.json({ error: 'Finish the draft before locking your lineup.' }, 409);
  const hash = await lineupHash(m.id, JSON.parse(m.you_picks), JSON.parse(m.bot_picks));
  const memo = memoText(m.id, hash);
  const { blockhash, lastValidBlockHeight } = await c.req.json<{ blockhash: string; lastValidBlockHeight: number }>();
  if (!blockhash || !lastValidBlockHeight) return c.json({ error: 'Missing a recent blockhash from devnet.' }, 400);
  const built = await buildLockTx(c.env.SPONSOR_SECRET, m.address, memo, blockhash, lastValidBlockHeight);
  await c.env.DB.prepare('INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at')
    .bind(`lock:${m.id}`, JSON.stringify({ messageB64: built.messageB64, hash, sponsor: built.sponsor }), now())
    .run();
  return c.json({ transaction: built.tx, memo, lineupHash: hash, network: 'devnet', feePaidBy: 'Dibs' });
});

app.post('/matches/:id/submit', authed, async (c) => {
  const { m, error } = await ownMatch(c);
  if (error) return error;
  if (m.status !== 'lockable') return c.json({ error: 'This lineup is already locked.' }, 409);
  const { signedTransaction } = await c.req.json<{ signedTransaction: string }>();
  const pending = await c.env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(`lock:${m.id}`).first<{ v: string }>();
  if (!pending) return c.json({ error: 'Lock your lineup again: the request expired.' }, 409);
  const { messageB64, hash, sponsor } = JSON.parse(pending.v);
  let signature: string;
  try {
    signature = await verifyLockTx(signedTransaction, messageB64, m.address, sponsor);
  } catch (e: any) {
    return c.json({ error: e.message }, 400);
  }
  const lockedAt = now();
  await c.env.DB.prepare('UPDATE matches SET lineup_hash = ?, lock_sig = ?, locked_at = ? WHERE id = ?').bind(hash, signature, lockedAt, m.id).run();
  const locked = { ...m, lineup_hash: hash, lock_sig: signature, locked_at: lockedAt };
  if (m.mode === 'replay') await settleReplay(c.env, locked);
  else await startLive(c.env, locked);
  const fresh = await c.env.DB.prepare('SELECT * FROM matches WHERE id = ?').bind(m.id).first();
  return c.json(await matchView(c.env, fresh));
});

function picksFor(cards: Card[], addresses: string[], price: (card: Card) => { start: number; end: number; status?: 'ok' | 'stale' | 'out' }): PickResult[] {
  return addresses.map((a) => {
    const card = cards.find((x) => x.address === a)!;
    return scorePick({ address: a, symbol: card.symbol, ...price(card) });
  });
}

async function settleReplay(env: Env, m: any) {
  const slate = await loadSlate(env.DB, m.slate_id);
  const cards: Card[] = JSON.parse(slate.cards);
  const price = (card: Card) => ({ start: card.replay!.start, end: card.replay!.end, status: card.replay!.status });
  const you = picksFor(cards, JSON.parse(m.you_picks), price);
  const bot = picksFor(cards, JSON.parse(m.bot_picks), price);
  const d = decide(you, bot);
  const race = (addresses: string[]) =>
    addresses.map((a) => {
      const card = cards.find((x) => x.address === a)!;
      return { address: a, path: racePath(card.replay!.start, card.replay!.series, card.replay!.end) };
    });
  const result = {
    you,
    bot,
    youTotal: d.a,
    botTotal: d.b,
    outcome: d.outcome,
    tiebreak: d.tiebreak ?? null,
    window: { start: slate.window_start, end: slate.window_end },
    method: 'Points per token = 100 × ln(end ÷ start), capped at ±70. Start and end are each the median of 15 one-minute closes from the token’s pool.',
    sources: cards
      .filter((c) => [...JSON.parse(m.you_picks), ...JSON.parse(m.bot_picks)].includes(c.address))
      .map((c) => ({ symbol: c.symbol, pool: c.pool, endpoint: `/onchain/networks/solana/pools/${c.pool}/ohlcv/minute` })),
    race: { you: race(JSON.parse(m.you_picks)), bot: race(JSON.parse(m.bot_picks)) },
  };
  await env.DB.prepare("UPDATE matches SET status = 'settled', window_start = ?, window_end = ?, result = ?, you_score = ?, outcome = ? WHERE id = ?")
    .bind(slate.window_start, slate.window_end, JSON.stringify(result), d.a, d.outcome, m.id)
    .run();
}

const LIVE_SECONDS: Record<string, number> = { sprint: 3600, live: 86_400 };

async function startLive(env: Env, m: any) {
  const slate = await loadSlate(env.DB, m.slate_id);
  const cards: Card[] = JSON.parse(slate.cards);
  const cg = new CoinGecko(env.COINGECKO_API_KEY);
  const all = [...JSON.parse(m.you_picks), ...JSON.parse(m.bot_picks)] as string[];
  const start = Math.floor(now() / 60) * 60;
  const startPrices: Record<string, number> = {};
  await Promise.all(
    all.map(async (a) => {
      const card = cards.find((x) => x.address === a)!;
      const candles = await cg.ohlcv(card.pool, 'minute', { aggregate: 1, limit: 30 });
      startPrices[a] = medianCloseAt(candles, start);
    }),
  );
  await env.DB.prepare("UPDATE matches SET status = 'live', window_start = ?, window_end = ?, start_prices = ? WHERE id = ?")
    .bind(start, start + (LIVE_SECONDS[m.mode] ?? 86_400), JSON.stringify(startPrices), m.id)
    .run();
}

async function liveScores(env: Env, m: any) {
  const startPrices: Record<string, number> = JSON.parse(m.start_prices ?? '{}');
  const all = Object.keys(startPrices);
  if (!all.length) return null;
  const rows = await env.DB.prepare(`SELECT address, price, updated_at FROM prices WHERE address IN (${all.map(() => '?').join(',')})`)
    .bind(...all)
    .all<{ address: string; price: number; updated_at: number }>();
  const latest = new Map(rows.results.map((r) => [r.address, r]));
  const slate = await loadSlate(env.DB, m.slate_id);
  const cards: Card[] = JSON.parse(slate.cards);
  const price = (card: Card) => ({ start: startPrices[card.address], end: latest.get(card.address)?.price ?? startPrices[card.address] });
  const you = picksFor(cards, JSON.parse(m.you_picks), price);
  const bot = picksFor(cards, JSON.parse(m.bot_picks), price);
  const d = decide(you, bot);
  const updated = Math.min(...rows.results.map((r) => r.updated_at));
  return { you, bot, youTotal: d.a, botTotal: d.b, leading: d.outcome, pricesUpdatedAt: Number.isFinite(updated) ? updated : null };
}

async function settleLive(env: Env, m: any) {
  const slate = await loadSlate(env.DB, m.slate_id);
  const cards: Card[] = JSON.parse(slate.cards);
  const cg = new CoinGecko(env.COINGECKO_API_KEY);
  const startPrices: Record<string, number> = JSON.parse(m.start_prices);
  const endPrices: Record<string, number> = {};
  const status: Record<string, 'ok' | 'stale' | 'out'> = {};
  await Promise.all(
    Object.keys(startPrices).map(async (a) => {
      const card = cards.find((x) => x.address === a)!;
      const candles = await cg.ohlcv(card.pool, 'minute', { aggregate: 1, limit: 30, before: m.window_end + 60 });
      const med = medianCloseAt(candles, m.window_end);
      const last = candles.at(-1);
      endPrices[a] = Number.isFinite(med) ? med : (last?.[4] ?? NaN);
      status[a] = !last ? 'out' : m.window_end - last[0] > 3600 ? 'stale' : 'ok';
    }),
  );
  const price = (card: Card) => ({ start: startPrices[card.address], end: endPrices[card.address], status: status[card.address] });
  const you = picksFor(cards, JSON.parse(m.you_picks), price);
  const bot = picksFor(cards, JSON.parse(m.bot_picks), price);
  const d = decide(you, bot);
  const result = {
    you,
    bot,
    youTotal: d.a,
    botTotal: d.b,
    outcome: d.outcome,
    tiebreak: d.tiebreak ?? null,
    window: { start: m.window_start, end: m.window_end },
    method: 'Points per token = 100 × ln(end ÷ start), capped at ±70. Start and end are each the median of 15 one-minute closes from the token’s pool.',
  };
  await env.DB.prepare("UPDATE matches SET status = 'settled', result = ?, you_score = ?, outcome = ? WHERE id = ?")
    .bind(JSON.stringify(result), d.a, d.outcome, m.id)
    .run();
}

app.get('/me/matches', authed, async (c) => {
  const rows = await c.env.DB.prepare('SELECT id, mode, slate_id, opponent, status, you_score, outcome, created_at FROM matches WHERE address = ? ORDER BY created_at DESC LIMIT 30')
    .bind(c.get('address'))
    .all();
  return c.json({ matches: rows.results });
});

app.get('/leaderboard', async (c) => {
  const slate = c.req.query('slate') ?? (await currentSlate(c.env.DB))?.id;
  const mode = c.req.query('mode') ?? 'replay';
  // One entry per wallet: its best settled score on this slate.
  const rows = await c.env.DB.prepare(
    `SELECT m.address, u.handle, MAX(m.you_score) AS score, COUNT(*) AS played
       FROM matches m JOIN users u ON u.address = m.address
      WHERE m.slate_id = ? AND m.mode = ? AND m.status = 'settled'
      GROUP BY m.address ORDER BY score DESC LIMIT 50`,
  )
    .bind(slate, mode)
    .all();
  return c.json({ slate, mode, entries: rows.results });
});

// ---------- scheduled work ----------

async function buildSlateStep(env: Env): Promise<string> {
  const t = now();
  const id = slateId(t);
  let slate = await loadSlate(env.DB, id);
  const cg = new CoinGecko(env.COINGECKO_API_KEY);
  if (!slate) {
    const w = replayWindow(t);
    await env.DB.prepare("INSERT INTO slates (id, status, built_at, window_start, window_end, cards, rejected) VALUES (?, 'discover', ?, ?, ?, '[]', '{}')")
      .bind(id, t, w.start, w.end)
      .run();
    slate = await loadSlate(env.DB, id);
  }
  if (slate.status === 'ready') return 'ready';
  if (slate.status === 'discover') {
    const pages = [];
    for (let p = 1; p <= DISCOVERY_PAGES; p++) pages.push(await cg.megafilter(p));
    const top = [...(await cg.topCoinIds())];
    const list = parseCandidates(pages).slice(0, CANDIDATES);
    await env.DB.prepare("UPDATE slates SET status = 'vet', candidates = ?, calls = calls + ? WHERE id = ?")
      .bind(JSON.stringify({ list, top, cursor: 0 }), cg.calls, id)
      .run();
    return 'discovered';
  }
  if (slate.status === 'vet') {
    const cand: { list: Candidate[]; top: string[]; cursor: number } = JSON.parse(slate.candidates);
    const cards: Card[] = JSON.parse(slate.cards);
    const rejected: Record<string, number> = JSON.parse(slate.rejected);
    const top = new Set(cand.top);
    let cursor = cand.cursor;
    while (cursor < cand.list.length && cards.length < SLATE_SIZE && cg.calls < 25) {
      const c = cand.list[cursor++];
      const info = await cg.tokenInfo(c.address);
      const f = passesFloors(info, top);
      if (f.ok) cards.push(cardFromInfo(c, info, t));
      else rejected[f.reason!] = (rejected[f.reason!] ?? 0) + 1;
    }
    const done = cursor >= cand.list.length || cards.length >= SLATE_SIZE;
    await env.DB.prepare('UPDATE slates SET status = ?, candidates = ?, cards = ?, rejected = ?, calls = calls + ? WHERE id = ?')
      .bind(done ? 'history' : 'vet', JSON.stringify({ ...cand, cursor }), JSON.stringify(cards), JSON.stringify(rejected), cg.calls, id)
      .run();
    return `vetted ${cursor}/${cand.list.length}, ${cards.length} cards`;
  }
  if (slate.status === 'history') {
    const cards: Card[] = JSON.parse(slate.cards);
    const todo = cards.filter((c) => !c.replay).slice(0, 8);
    const filled = await Promise.all(todo.map((c) => fillHistory(cg, c, slate.window_start, slate.window_end)));
    const byAddr = new Map(filled.map((c) => [c.address, c]));
    const next = cards.map((c) => byAddr.get(c.address) ?? c);
    const done = next.every((c) => c.replay);
    await env.DB.prepare('UPDATE slates SET status = ?, cards = ?, calls = calls + ? WHERE id = ?')
      .bind(done ? 'ready' : 'history', JSON.stringify(next), cg.calls, id)
      .run();
    return done ? 'ready' : `history ${next.filter((c) => c.replay).length}/${next.length}`;
  }
  return slate.status;
}

async function refreshLivePrices(env: Env) {
  const live = await env.DB.prepare("SELECT start_prices FROM matches WHERE status = 'live'").all<{ start_prices: string }>();
  const addrs = [...new Set(live.results.flatMap((r) => Object.keys(JSON.parse(r.start_prices ?? '{}'))))];
  if (!addrs.length) return 0;
  const cg = new CoinGecko(env.COINGECKO_API_KEY);
  for (let i = 0; i < addrs.length; i += 100) {
    const res = await cg.tokenPrices(addrs.slice(i, i + 100));
    const prices = res.data.attributes.token_prices;
    const stmt = env.DB.prepare('INSERT INTO prices (address, price, updated_at) VALUES (?, ?, ?) ON CONFLICT(address) DO UPDATE SET price = excluded.price, updated_at = excluded.updated_at');
    await env.DB.batch(Object.entries(prices).map(([a, p]) => stmt.bind(a, Number(p), now())));
  }
  return addrs.length;
}

async function settleDue(env: Env) {
  const due = await env.DB.prepare("SELECT * FROM matches WHERE status = 'live' AND window_end < ? ORDER BY window_end LIMIT 3").bind(now() - 120).all();
  for (const m of due.results) await settleLive(env, m);
  return due.results.length;
}

export async function tick(env: Env) {
  const log: Record<string, unknown> = {};
  log.slate = await buildSlateStep(env).catch((e) => `slate error: ${e.message}`);
  log.prices = await refreshLivePrices(env).catch((e) => `price error: ${e.message}`);
  log.settled = await settleDue(env).catch((e) => `settle error: ${e.message}`);
  await env.DB.prepare('DELETE FROM nonces WHERE created_at < ?').bind(now() - 3600).run();
  return log;
}

// Lets us run the scheduled job by hand during development.
app.post('/dev/tick', async (c) => {
  if (!c.req.url.startsWith('http://localhost') && !c.req.url.startsWith('http://127.0.0.1')) return c.json({ error: 'Not found' }, 404);
  return c.json(await tick(c.env));
});

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(tick(env).then((log) => console.log(JSON.stringify(log))));
  },
};
