// Dibs API (Cloudflare Worker). The app talks only to this; the CoinGecko key never leaves here.

import { Hono } from 'hono';
import { ATTRIBUTION, CoinGecko } from './coingecko.ts';
import { BOTS, lineupHash, runBot, validateYourPick, whoseTurn, type Side } from './draft.ts';
import { issueSession, newNonce, readSession, verifySiws, NONCE_TTL_SECONDS, SIWS_DOMAIN } from './auth.ts';
import { decide, medianCloseAt, racePath, scorePick, type PickResult } from './scoring.ts';
import { CANDIDATES, DISCOVERY_PAGES, FLOORS, SLATE_SIZE, cardFromInfo, fillHistory, parseCandidates, passesFloors, replayWindow, slateId, type Candidate, type Card } from './slate.ts';
import { buildLockTx, explorerUrl, memoText, verifyLockTx } from './solana.ts';
import { sendPush } from './push.ts';
import { ICON_PNG } from './icon.ts';

export interface Env {
  DB: D1Database;
  COINGECKO_API_KEY: string;
  SESSION_SECRET: string;
  SPONSOR_SECRET: string; // base64 of the 64-byte devnet fee-payer keypair
  FCM_SERVICE_ACCOUNT?: string; // Firebase service account JSON; push is off without it
  APK_URL?: string; // where invite pages send people who don't have the app yet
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
  return c.json({ nonce, domain: SIWS_DOMAIN, statement: 'Sign in to Dibs. This is free and does not move any funds.' });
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
// A match has two seats. The host (`address`) is always stored as 'you'. The other seat is a bot,
// or in a friend challenge a second wallet (`friend`) whose picks live in bot_picks. Every view is
// returned from the viewer's own side, so the app never has to know which seat it holds.

function seededFirst(id: string): Side {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return h & 1 ? 'you' : 'bot';
}

type Seat = 'host' | 'guest';
const isFriendMatch = (m: any) => m.opponent === 'friend';
const sideOf = (seat: Seat): Side => (seat === 'host' ? 'you' : 'bot');
const flipSide = (s: Side): Side => (s === 'you' ? 'bot' : 'you');
const flipOutcome = (o: string | null) => (o === 'win' ? 'loss' : o === 'loss' ? 'win' : o);

function seatOf(m: any, address: string): Seat | null {
  if (m.address === address) return 'host';
  if (isFriendMatch(m) && m.friend && m.friend === address) return 'guest';
  return null;
}

async function handles(db: D1Database, addresses: (string | null | undefined)[]) {
  const list = [...new Set(addresses.filter(Boolean) as string[])];
  if (!list.length) return new Map<string, string>();
  const rows = await db
    .prepare(`SELECT address, handle FROM users WHERE address IN (${list.map(() => '?').join(',')})`)
    .bind(...list)
    .all<{ address: string; handle: string }>();
  return new Map(rows.results.map((r) => [r.address, r.handle]));
}

function friendProfile(handle: string | undefined) {
  return handle
    ? { id: 'friend', name: handle, code: handle.slice(0, 3).toUpperCase(), style: 'A real person, not a bot.', human: true }
    : { id: 'friend', name: 'Your friend', code: '???', style: 'Waiting for them to open your invite.', human: true };
}

function flipResult(r: any) {
  return {
    ...r,
    you: r.bot,
    bot: r.you,
    youTotal: r.botTotal,
    botTotal: r.youTotal,
    outcome: flipOutcome(r.outcome),
    race: r.race ? { you: r.race.bot, bot: r.race.you } : r.race,
  };
}

async function matchView(env: Env, m: any, viewer: string) {
  const slate = await loadSlate(env.DB, m.slate_id);
  const cards: Card[] = JSON.parse(slate.cards);
  const host: string[] = JSON.parse(m.you_picks);
  const other: string[] = JSON.parse(m.bot_picks);
  const flip = seatOf(m, viewer) === 'guest';
  const friend = isFriendMatch(m);
  const names = friend ? await handles(env.DB, [m.address, m.friend]) : new Map<string, string>();
  const hostTurn = m.status === 'drafting' ? whoseTurn(m.first, host.length, other.length) : null;
  const myLock = flip ? m.friend_lock_sig : m.lock_sig;
  const theirLock = flip ? m.lock_sig : m.friend_lock_sig;
  const view: any = {
    id: m.id,
    mode: m.mode,
    slateId: m.slate_id,
    // 'locked' means: you have locked, your friend hasn't yet.
    status: m.status === 'lockable' && myLock ? 'locked' : m.status,
    first: flip ? flipSide(m.first) : m.first,
    turn: hostTurn ? (flip ? flipSide(hostTurn) : hostTurn) : null,
    opponent: friend ? friendProfile(names.get(flip ? m.address : m.friend)) : BOTS.find((b) => b.id === m.opponent),
    friend,
    host: !flip,
    opponentLocked: friend ? !!theirLock : true,
    youPicks: flip ? other : host,
    botPicks: flip ? host : other,
    cards: cards.map(publicCard),
    lock: myLock ? { signature: myLock, explorer: explorerUrl(myLock), lineupHash: m.lineup_hash, lockedAt: flip ? m.friend_locked_at : m.locked_at } : null,
    window: m.window_start ? { start: m.window_start, end: m.window_end } : null,
    result: m.result ? (flip ? flipResult(JSON.parse(m.result)) : JSON.parse(m.result)) : null,
    attribution: ATTRIBUTION,
  };
  if (m.status === 'live') view.live = await liveScores(env, m);
  return view;
}

/** Runs work after the response when the runtime allows it (Workers), otherwise in the background. */
function later(c: any, work: Promise<unknown>) {
  const safe = work.catch((e) => console.error('background', e));
  try {
    c.executionCtx.waitUntil(safe);
  } catch {
    /* no execution context outside Workers */
  }
}

async function notify(env: Env, address: string | null, title: string, body: string, matchId: string) {
  if (!address) return;
  const user = await env.DB.prepare('SELECT push_token FROM users WHERE address = ?').bind(address).first<{ push_token: string | null }>();
  const res = await sendPush(env.FCM_SERVICE_ACCOUNT, user?.push_token, { title, body, data: { matchId, url: `dibs://draft/${matchId}` } });
  if (res === 'unregistered') await env.DB.prepare('UPDATE users SET push_token = NULL WHERE address = ?').bind(address).run();
}

const loadMatch = (db: D1Database, id: string) => db.prepare('SELECT * FROM matches WHERE id = ?').bind(id).first<any>();

app.post('/matches', authed, async (c) => {
  const { mode = 'replay', opponent = 'dan' } = await c.req.json<{ mode?: string; opponent?: string }>().catch(() => ({}) as any);
  if (!['replay', 'sprint', 'live'].includes(mode)) return c.json({ error: 'Unknown match type.' }, 400);
  const friend = opponent === 'friend';
  if (!friend && !BOTS.some((b) => b.id === opponent)) return c.json({ error: 'Unknown opponent.' }, 400);
  if (friend && mode !== 'replay') return c.json({ error: 'Friend challenges are replay matches for now.' }, 400);
  const slate = await currentSlate(c.env.DB);
  if (!slate) return c.json({ error: 'Today’s slate is still being scouted. Try again in a minute.' }, 503);
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const first = seededFirst(id);
  const cards: Card[] = JSON.parse(slate.cards);
  const bot = friend ? [] : runBot(opponent, first, cards, [], [], id);
  await c.env.DB.prepare(
    'INSERT INTO matches (id, mode, slate_id, address, opponent, first, created_at, status, you_picks, bot_picks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, mode, slate.id, c.get('address'), opponent, first, now(), friend ? 'waiting' : 'drafting', '[]', JSON.stringify(bot))
    .run();
  return c.json(await matchView(c.env, await loadMatch(c.env.DB, id), c.get('address')));
});

async function seatedMatch(c: any): Promise<{ m?: any; seat?: Seat; error?: Response }> {
  const m = await loadMatch(c.env.DB, c.req.param('id'));
  if (!m) return { error: c.json({ error: 'Match not found.' }, 404) };
  const seat = seatOf(m, c.get('address'));
  if (!seat) return { error: c.json({ error: 'That match belongs to another wallet.' }, 403) };
  return { m, seat };
}

app.get('/matches/:id', authed, async (c) => {
  const { m, error } = await seatedMatch(c);
  if (error) return error;
  return c.json(await matchView(c.env, m, c.get('address')));
});

// Public preview of an invite, shown before the friend signs in.
app.get('/invites/:id', async (c) => {
  const m = await loadMatch(c.env.DB, c.req.param('id'));
  if (!m || !isFriendMatch(m)) return c.json({ error: 'This invite link doesn’t exist.' }, 404);
  const names = await handles(c.env.DB, [m.address]);
  return c.json({ id: m.id, host: names.get(m.address) ?? 'A friend', open: m.status === 'waiting', slateId: m.slate_id });
});

app.post('/matches/:id/join', authed, async (c) => {
  const me = c.get('address');
  const m = await loadMatch(c.env.DB, c.req.param('id'));
  if (!m || !isFriendMatch(m)) return c.json({ error: 'This invite link doesn’t exist.' }, 404);
  if (m.address === me) return c.json({ error: 'This is your own challenge. Send the link to a friend.' }, 400);
  if (m.friend === me) return c.json(await matchView(c.env, m, me));
  const joined = await c.env.DB.prepare("UPDATE matches SET friend = ?, status = 'drafting' WHERE id = ? AND status = 'waiting' AND friend IS NULL RETURNING *")
    .bind(me, m.id)
    .first<any>();
  if (!joined) return c.json({ error: 'Someone else already accepted this challenge.' }, 409);
  const names = await handles(c.env.DB, [me]);
  const hostFirst = joined.first === 'you';
  later(c, notify(c.env, joined.address, 'Challenge accepted', `${names.get(me)} is in. ${hostFirst ? 'You’re on the clock.' : 'They pick first.'}`, joined.id));
  return c.json(await matchView(c.env, joined, me));
});

app.post('/matches/:id/pick', authed, async (c) => {
  const { m, seat, error } = await seatedMatch(c);
  if (error) return error;
  if (m.status === 'waiting') return c.json({ error: 'Your friend hasn’t accepted yet.' }, 409);
  if (m.status !== 'drafting') return c.json({ error: 'The draft is already over.' }, 409);
  const { address } = await c.req.json<{ address: string }>();
  const slate = await loadSlate(c.env.DB, m.slate_id);
  const cards: Card[] = JSON.parse(slate.cards);
  const you: string[] = JSON.parse(m.you_picks);
  let bot: string[] = JSON.parse(m.bot_picks);
  const side = sideOf(seat!);
  const problem = validateYourPick(m.first, cards, you, bot, address, side);
  if (problem) return c.json({ error: problem }, 409);
  (side === 'you' ? you : bot).push(address);
  const friend = isFriendMatch(m);
  if (!friend) bot = runBot(m.opponent, m.first, cards, you, bot, m.id);
  const next = whoseTurn(m.first, you.length, bot.length);
  const status = next === null ? 'lockable' : 'drafting';
  // The pick-count guard stops two quick taps from both landing.
  const saved = await c.env.DB.prepare('UPDATE matches SET you_picks = ?, bot_picks = ?, status = ? WHERE id = ? AND you_picks = ? AND bot_picks = ? RETURNING *')
    .bind(JSON.stringify(you), JSON.stringify(bot), status, m.id, m.you_picks, m.bot_picks)
    .first<any>();
  if (!saved) return c.json({ error: 'The draft moved on. Pull to refresh.' }, 409);
  if (friend && (next === null || next !== side)) {
    const other = seat === 'host' ? m.friend : m.address;
    const names = await handles(c.env.DB, [c.get('address')]);
    const symbol = cards.find((x) => x.address === address)?.symbol ?? 'a coin';
    later(
      c,
      next === null
        ? notify(c.env, other, 'Draft complete', `${names.get(c.get('address'))} took ${symbol}. Lock your lineup to start the match.`, m.id)
        : notify(c.env, other, 'You’re on the clock', `${names.get(c.get('address'))} took ${symbol}. Your pick.`, m.id),
    );
  }
  return c.json(await matchView(c.env, saved, c.get('address')));
});

app.post('/matches/:id/lock', authed, async (c) => {
  const { m, seat, error } = await seatedMatch(c);
  if (error) return error;
  if (m.status !== 'lockable') return c.json({ error: 'Finish the draft before locking your lineup.' }, 409);
  if (seat === 'host' ? m.lock_sig : m.friend_lock_sig) return c.json({ error: 'Your lineup is already locked.' }, 409);
  const hash = await lineupHash(m.id, JSON.parse(m.you_picks), JSON.parse(m.bot_picks));
  const memo = memoText(m.id, hash);
  const { blockhash, lastValidBlockHeight } = await c.req.json<{ blockhash: string; lastValidBlockHeight: number }>();
  if (!blockhash || !lastValidBlockHeight) return c.json({ error: 'Missing a recent blockhash from devnet.' }, 400);
  const player = seat === 'host' ? m.address : m.friend;
  const built = await buildLockTx(c.env.SPONSOR_SECRET, player, memo, blockhash, lastValidBlockHeight);
  await c.env.DB.prepare('INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at')
    .bind(`lock:${m.id}:${seat}`, JSON.stringify({ messageB64: built.messageB64, hash, sponsor: built.sponsor }), now())
    .run();
  return c.json({ transaction: built.tx, memo, lineupHash: hash, network: 'devnet', feePaidBy: 'Dibs' });
});

app.post('/matches/:id/submit', authed, async (c) => {
  const { m, seat, error } = await seatedMatch(c);
  if (error) return error;
  if (m.status !== 'lockable' || (seat === 'host' ? m.lock_sig : m.friend_lock_sig)) return c.json({ error: 'This lineup is already locked.' }, 409);
  const { signedTransaction } = await c.req.json<{ signedTransaction: string }>();
  const pending = await c.env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(`lock:${m.id}:${seat}`).first<{ v: string }>();
  if (!pending) return c.json({ error: 'Lock your lineup again: the request expired.' }, 409);
  const { messageB64, hash, sponsor } = JSON.parse(pending.v);
  const player = seat === 'host' ? m.address : m.friend;
  let signature: string;
  try {
    signature = await verifyLockTx(signedTransaction, messageB64, player, sponsor);
  } catch (e: any) {
    return c.json({ error: e.message }, 400);
  }
  const [sigCol, atCol] = seat === 'host' ? ['lock_sig', 'locked_at'] : ['friend_lock_sig', 'friend_locked_at'];
  await c.env.DB.prepare(`UPDATE matches SET lineup_hash = ?, ${sigCol} = ?, ${atCol} = ? WHERE id = ?`).bind(hash, signature, now(), m.id).run();
  const locked = await loadMatch(c.env.DB, m.id);
  if (!isFriendMatch(locked)) {
    if (locked.mode === 'replay') await settleReplay(c.env, locked);
    else await startLive(c.env, locked);
  } else {
    const other = seat === 'host' ? locked.friend : locked.address;
    const names = await handles(c.env.DB, [player]);
    if (locked.lock_sig && locked.friend_lock_sig) {
      await settleReplay(c.env, locked);
      later(c, notify(c.env, other, 'Full time', `Both lineups are locked. See who won against ${names.get(player)}.`, m.id));
    } else {
      later(c, notify(c.env, other, 'Lineup locked', `${names.get(player)} locked their lineup. Lock yours to start the match.`, m.id));
    }
  }
  return c.json(await matchView(c.env, await loadMatch(c.env.DB, m.id), c.get('address')));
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
  await env.DB.prepare("UPDATE matches SET status = 'settled', window_start = ?, window_end = ?, result = ?, you_score = ?, friend_score = ?, outcome = ? WHERE id = ?")
    .bind(slate.window_start, slate.window_end, JSON.stringify(result), d.a, isFriendMatch(m) ? d.b : null, d.outcome, m.id)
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
  const me = c.get('address');
  const rows = await c.env.DB.prepare(
    `SELECT m.*, uh.handle AS host_handle, uf.handle AS friend_handle
       FROM matches m
       LEFT JOIN users uh ON uh.address = m.address
       LEFT JOIN users uf ON uf.address = m.friend
      WHERE m.address = ? OR m.friend = ?
      ORDER BY m.created_at DESC LIMIT 30`,
  )
    .bind(me, me)
    .all<any>();
  const matches = rows.results.map((m) => {
    const guest = m.address !== me;
    const myLock = guest ? m.friend_lock_sig : m.lock_sig;
    return {
      id: m.id,
      mode: m.mode,
      slate_id: m.slate_id,
      opponent: m.opponent,
      opponent_name: isFriendMatch(m) ? (guest ? m.host_handle : (m.friend_handle ?? null)) : (BOTS.find((b) => b.id === m.opponent)?.name ?? m.opponent),
      status: m.status === 'lockable' && myLock ? 'locked' : m.status,
      your_turn: m.status === 'drafting' && whoseTurn(m.first, JSON.parse(m.you_picks).length, JSON.parse(m.bot_picks).length) === (guest ? 'bot' : 'you'),
      you_score: guest ? m.friend_score : m.you_score,
      outcome: guest ? flipOutcome(m.outcome) : m.outcome,
      created_at: m.created_at,
    };
  });
  return c.json({ matches });
});

// The one match the home-screen widget should show: anything waiting on you first, then the latest result.
app.get('/me/widget', authed, async (c) => {
  const me = c.get('address');
  const rows = await c.env.DB.prepare(
    `SELECT m.*, uh.handle AS host_handle, uf.handle AS friend_handle
       FROM matches m
       LEFT JOIN users uh ON uh.address = m.address
       LEFT JOIN users uf ON uf.address = m.friend
      WHERE (m.address = ? OR m.friend = ?) AND m.status != 'waiting'
      ORDER BY m.created_at DESC LIMIT 20`,
  )
    .bind(me, me)
    .all<any>();
  const view = rows.results.map((m) => {
    const guest = m.address !== me;
    const friend = isFriendMatch(m);
    const bot = BOTS.find((b) => b.id === m.opponent);
    const name: string = friend ? ((guest ? m.host_handle : m.friend_handle) ?? 'Your friend') : (bot?.name ?? 'Bot');
    const code: string = friend ? name.slice(0, 3).toUpperCase() : (bot?.code ?? 'BOT');
    const myLock = guest ? m.friend_lock_sig : m.lock_sig;
    const yourTurn = m.status === 'drafting' && whoseTurn(m.first, JSON.parse(m.you_picks).length, JSON.parse(m.bot_picks).length) === (guest ? 'bot' : 'you');
    const r = m.result ? JSON.parse(m.result) : null;
    const kind = yourTurn ? 'turn' : m.status === 'lockable' && !myLock ? 'lock' : m.status === 'drafting' || m.status === 'lockable' ? 'waiting' : m.status === 'settled' ? 'result' : 'live';
    return {
      kind,
      matchId: m.id,
      opponentName: name,
      opponentCode: code,
      you: r ? (guest ? r.botTotal : r.youTotal) : null,
      them: r ? (guest ? r.youTotal : r.botTotal) : null,
      outcome: r ? (guest ? flipOutcome(r.outcome) : r.outcome) : null,
      at: m.created_at,
    };
  });
  const rank: Record<string, number> = { turn: 0, lock: 1, waiting: 2, live: 3, result: 4 };
  const pick = [...view].sort((a, b) => rank[a.kind] - rank[b.kind] || b.at - a.at)[0] ?? null;
  return c.json({ match: pick });
});

app.post('/me/push', authed, async (c) => {
  const { token } = await c.req.json<{ token?: string | null }>().catch(() => ({}) as any);
  if (token !== null && (typeof token !== 'string' || token.length > 4096)) return c.json({ error: 'That push token looks wrong.' }, 400);
  await c.env.DB.prepare('UPDATE users SET push_token = ? WHERE address = ?').bind(token, c.get('address')).run();
  return c.json({ ok: true, push: !!c.env.FCM_SERVICE_ACCOUNT });
});

app.get('/leaderboard', async (c) => {
  const slate = c.req.query('slate') ?? (await currentSlate(c.env.DB))?.id;
  const mode = c.req.query('mode') ?? 'replay';
  // One entry per wallet: its best settled score on this slate, from either seat of a match.
  const rows = await c.env.DB.prepare(
    `SELECT s.address, u.handle, MAX(s.score) AS score, COUNT(*) AS played FROM (
        SELECT address, you_score AS score FROM matches WHERE slate_id = ? AND mode = ? AND status = 'settled'
        UNION ALL
        SELECT friend AS address, friend_score AS score FROM matches WHERE slate_id = ? AND mode = ? AND status = 'settled' AND friend IS NOT NULL
      ) s JOIN users u ON u.address = s.address
      GROUP BY s.address ORDER BY score DESC LIMIT 50`,
  )
    .bind(slate, mode, slate, mode)
    .all();
  return c.json({ slate, mode, entries: rows.results });
});

// The link people actually share. Messaging apps don't make dibs:// tappable, so this page does it.
const PRIVACY = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dibs privacy policy</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 20px;color:#F2F4F7;background:#0D0F13}h1,h2{line-height:1.2}a{color:#FFB040}</style></head><body>
<h1>Dibs privacy policy</h1><p>Last updated 9 December 2026.</p>
<p>Dibs is a free fantasy draft game. There are no accounts, entry fees, prizes or payments, and no ads or analytics.</p>
<h2>What Dibs stores</h2><ul>
<li><b>Your wallet address</b>, after you sign in with your wallet. It identifies you and appears on leaderboards in shortened form.</li>
<li><b>Your matches</b>: your picks, your opponent, scores, and the signatures of your lineup-lock transactions.</li>
<li><b>A push notification token</b>, only if you allow notifications. It is used to tell you about your friend matches and is deleted when Firebase reports it no longer works.</li></ul>
<h2>What is public</h2><p>Lineup locks are Solana devnet transactions. Their memo holds a fingerprint of both lineups and your wallet address is a signer, so anyone can see them on a block explorer.</p>
<h2>Who else handles data</h2><ul>
<li><b>Cloudflare</b> hosts the Dibs server and database.</li>
<li><b>Google Firebase Cloud Messaging</b> delivers notifications, using your push token.</li>
<li><b>CoinGecko</b> supplies market data. Dibs calls it from the server and sends it nothing about you.</li>
<li><b>Your wallet app</b> handles your keys. Dibs never sees them.</li></ul>
<h2>Your choices</h2><p>You can turn off notifications in Android settings at any time. To have your data removed, open an issue on the <a href="https://github.com/patrickballard/dibs">Dibs GitHub repository</a> with your wallet address.</p>
</body></html>`;

app.get('/privacy', (c) => c.html(PRIVACY));

// Wallets show this icon when Dibs asks to connect or sign.
app.get('/icon.png', () => {
  const bytes = Uint8Array.from(atob(ICON_PNG), (ch) => ch.charCodeAt(0));
  return new Response(bytes, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } });
});

// Ties this domain to the Android app signed with the Dibs release key, so wallets can verify the app's identity.
const RELEASE_CERT_SHA256 = 'BC:2A:03:C2:C6:47:5B:6C:34:FF:82:97:F7:20:3B:39:25:D8:E7:49:25:54:CF:EF:C1:13:BD:9B:7B:38:CD:47';
app.get('/.well-known/assetlinks.json', (c) =>
  c.json([
    {
      relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
      target: { namespace: 'android_app', package_name: 'com.playdibs.app', sha256_cert_fingerprints: [RELEASE_CERT_SHA256] },
    },
  ]),
);

app.get('/j/:id', async (c) => {
  const m = await loadMatch(c.env.DB, c.req.param('id'));
  const esc = (t: string) => t.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  const host = m && isFriendMatch(m) ? ((await handles(c.env.DB, [m.address])).get(m.address) ?? 'A friend') : null;
  const id = esc(c.req.param('id'));
  const apk = c.env.APK_URL ? `<p><a class="alt" href="${esc(c.env.APK_URL)}">No Dibs yet? Get the Android app</a></p>` : '';
  const body = !host
    ? '<h1>Invite not found</h1><p>Ask your friend to send the link again.</p>'
    : m.status !== 'waiting'
      ? `<h1>Already taken</h1><p>${esc(host)}’s challenge already has an opponent.</p>`
      : `<h1>${esc(host)} called dibs first</h1><p>Draft five Solana memecoins against them, then watch the real prices decide it.</p><p><a class="btn" href="dibs://join/${id}">Open in Dibs</a></p>${apk}`;
  return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dibs challenge</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0D0F13;color:#F2F4F7;font:17px/1.5 system-ui,sans-serif;padding:24px;box-sizing:border-box}
main{max-width:420px}h1{font-style:italic;font-weight:900;font-size:40px;line-height:1;text-transform:uppercase;margin:0 0 12px}p{color:#9AA3B2}
.btn{display:block;text-align:center;background:#FFB040;color:#0D0F13;font-weight:700;padding:16px;border-radius:14px;text-decoration:none;margin-top:24px}.alt{color:#FFB040}</style></head>
<body><main>${body}</main></body></html>`);
});

// A shared result: a page that unfurls with the score in X, Telegram or iMessage and sends people to the app.
// ?s=g shows the guest's side of a friend match.
app.get('/r/:id', async (c) => {
  const esc = (t: string) => t.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  const m = await loadMatch(c.env.DB, c.req.param('id'));
  const base = new URL(c.req.url).origin;
  if (!m || m.status !== 'settled' || !m.result) return c.html('<!doctype html><title>Dibs</title><body style="background:#0D0F13;color:#F2F4F7;font:17px system-ui;padding:40px">This match hasn’t finished yet.</body>', 404);
  const guest = isFriendMatch(m) && c.req.query('s') === 'g';
  const r = guest ? flipResult(JSON.parse(m.result)) : JSON.parse(m.result);
  const names = await handles(c.env.DB, [m.address, m.friend].filter(Boolean));
  const me = (guest ? names.get(m.friend) : names.get(m.address)) ?? 'A Dibs player';
  const them = isFriendMatch(m) ? ((guest ? names.get(m.address) : names.get(m.friend)) ?? 'a friend') : `${BOTS.find((b) => b.id === m.opponent)?.name ?? 'a bot'} (bot)`;
  const sig = guest ? m.friend_lock_sig : m.lock_sig;
  const pts = (n: number) => (n > 0 ? `+${n.toFixed(1)}` : n < 0 ? `−${Math.abs(n).toFixed(1)}` : '0.0');
  const verdict = r.outcome === 'win' ? `${me} wins` : r.outcome === 'loss' ? `${them} wins` : 'Draw';
  const title = `${verdict}: ${pts(r.youTotal)} to ${pts(r.botTotal)} on Dibs`;
  const desc = `${me} drafted ${r.you.map((p: any) => p.symbol).join(', ')} against ${them}. Real CoinGecko prices decided it. Lineups locked on Solana.`;
  const rows = (side: any[]) => side.map((p: any) => `<li><b>${esc(p.symbol)}</b><span class="${p.points >= 0 ? 'up' : 'dn'}">${pts(p.points)}</span></li>`).join('');
  const apk = c.env.APK_URL ? esc(c.env.APK_URL) : '';
  return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${base}/icon.png"><meta property="og:type" content="website">
<meta name="twitter:card" content="summary"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(desc)}"><meta name="twitter:image" content="${base}/icon.png">
<style>body{margin:0;background:#0D0F13;color:#F2F4F7;font:16px/1.45 system-ui,sans-serif;padding:28px 20px}main{max-width:440px;margin:0 auto}
.brand{color:#FFB040;font-weight:900;font-style:italic;font-size:28px;letter-spacing:-.5px}h1{font-weight:900;font-style:italic;text-transform:uppercase;font-size:44px;line-height:1;margin:18px 0 6px}
.score{display:flex;justify-content:space-between;font-weight:900;font-style:italic;font-size:48px;margin:18px 0}.you{color:#FFB040}.them{color:#6FD3FF}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:18px}.cols h2{font-size:13px;color:#9AA3B2;font-weight:600;margin:0 0 6px;text-transform:uppercase;letter-spacing:.5px}
ul{list-style:none;margin:0;padding:0}li{display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid #222833}.up{color:#4ADE9A}.dn{color:#FF7A6B}
.btn{display:block;text-align:center;background:#FFB040;color:#0D0F13;font-weight:800;padding:16px;border-radius:14px;text-decoration:none;margin-top:28px}
p,.small{color:#9AA3B2}.small{font-size:13px}a{color:#FFB040}</style></head><body><main>
<div class="brand">DIBS</div><h1>${esc(verdict)}</h1><p>${esc(me)} vs ${esc(them)}</p>
<div class="score"><span class="you">${pts(r.youTotal)}</span><span class="them">${pts(r.botTotal)}</span></div>
<div class="cols"><div><h2>${esc(me)}</h2><ul>${rows(r.you)}</ul></div><div><h2>${esc(them)}</h2><ul>${rows(r.bot)}</ul></div></div>
<a class="btn" href="dibs://">Call dibs on today’s slate</a>
${apk ? `<p style="text-align:center"><a href="${apk}">Get Dibs for Android</a></p>` : ''}
<p class="small">Points per coin = 100 × ln(end ÷ start), capped at ±70, from CoinGecko one-minute candles. ${sig ? `Lineup <a href="${esc(explorerUrl(sig))}">locked on Solana devnet</a>.` : ''} No money involved.</p>
<p class="small">Price data by CoinGecko. On-chain data provided by GeckoTerminal.</p>
</main></body></html>`);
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
