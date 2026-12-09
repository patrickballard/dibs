// Daily slate: the 20 long-tail Solana tokens you can call dibs on.
// Built in small steps so each Worker invocation stays under the free plan's subrequest limit.

import type { CoinGecko } from './coingecko.ts';
import { medianCloseAt, type Candle } from './scoring.ts';

export const SLATE_SIZE = 20;
export const CANDIDATES = 90;
export const DISCOVERY_PAGES = 10;

/** The rules a token must pass, shown in the app exactly as written here. */
export const FLOORS = {
  liquidityUsdMin: 100_000,
  volume24hUsdMin: 100_000,
  poolAgeHoursMin: 48,
  trades24hMin: 500,
  fdvUsdMax: 2_000_000_000,
  // "Long tail" = not in CoinGecko's top 100 coins by market cap, not a stablecoin, not staked SOL.
  excludeTopByMarketCap: 100,
  gtScoreMin: 50,
  top10HoldersPctMax: 60,
} as const;
// Mint and freeze authority are not exclusions: they are shown on the card as scouting risks.

const NOT_LONG_TAIL = new Set(['SOL', 'WSOL', 'USDC', 'USDT', 'PYUSD', 'USDS', 'USD1', 'USDG', 'EURC', 'CASH', 'CBBTC', 'WBTC', 'ZBTC', 'BTC', 'WETH', 'ETH', 'JITOSOL', 'MSOL', 'BSOL', 'JUPSOL', 'INF', 'BNSOL', 'HSOL', 'HYPE', 'ZEC', 'XRP', 'BNB', 'SUI', 'LINK', 'ADA', 'AVAX', 'TRX', 'TON', 'LTC', 'BCH']);

export interface Candidate {
  address: string;
  symbol: string;
  name: string;
  pool: string;
  dex: string;
  poolCreatedAt: string;
  liquidityUsd: number;
  volume24hUsd: number;
  buys24h: number;
  sells24h: number;
  fdvUsd: number;
}

export interface Card extends Candidate {
  image: string | null;
  gtScore: number;
  gtScoreDetails: Record<string, number>;
  holders: number;
  top10Pct: number;
  developer: string | null;
  mintAuthority: 'revoked' | 'live' | 'unknown';
  freezeAuthority: 'revoked' | 'live' | 'unknown';
  sparkline: number[]; // 7 days up to the window start (hidden part excluded)
  change7dPct: number;
  replay?: { start: number; end: number; series: Array<[number, number]>; status: 'ok' | 'stale' | 'out' };
  fetchedAt: number;
}

export function parseCandidates(pages: any[]): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const page of pages) {
    const inc = new Map<string, any>((page?.included ?? []).map((i: any) => [i.id, i.attributes]));
    for (const p of page?.data ?? []) {
      const a = p.attributes;
      const baseId: string = p.relationships?.base_token?.data?.id ?? '';
      const address = baseId.split('_').slice(1).join('_');
      const t = inc.get(baseId) ?? {};
      const symbol = String(t.symbol ?? '').trim();
      const price = Number(a.base_token_price_usd);
      const fdv = Number(a.fdv_usd ?? 0);
      if (!address || seen.has(address)) continue;
      if (NOT_LONG_TAIL.has(symbol.toUpperCase())) continue;
      if (price > 0.97 && price < 1.03) continue; // stablecoin-shaped
      if (fdv > FLOORS.fdvUsdMax) continue;
      seen.add(address);
      out.push({
        address,
        symbol,
        name: String(t.name ?? symbol),
        pool: a.address,
        dex: p.relationships?.dex?.data?.id ?? '',
        poolCreatedAt: a.pool_created_at,
        liquidityUsd: Number(a.reserve_in_usd),
        volume24hUsd: Number(a.volume_usd?.h24 ?? 0),
        buys24h: Number(a.transactions?.h24?.buys ?? 0),
        sells24h: Number(a.transactions?.h24?.sells ?? 0),
        fdvUsd: fdv,
      });
    }
  }
  return onePerTicker(out);
}

/** Copycat launches reuse a popular ticker. A slate with three "UBF"s reads as broken, so keep only the
 * deepest pool for each ticker: the original nearly always has far more liquidity than its clones. */
export function onePerTicker(list: Candidate[]): Candidate[] {
  const best = new Map<string, Candidate>();
  for (const c of list) {
    const k = c.symbol.toUpperCase();
    const cur = best.get(k);
    if (!cur || c.liquidityUsd > cur.liquidityUsd) best.set(k, c);
  }
  return list.filter((c) => best.get(c.symbol.toUpperCase()) === c);
}

/** Tokenised stocks (xStocks, Backpack, Ondo), wrapped or bridged majors and commodities trade on
 * Solana DEXes but aren't long-tail memecoins. Matched against the token's name and symbol. */
export const NOT_MEMECOIN = /xstock|securities|tokeni[sz]ed|\bondo\b|\bstock\b|\bwrapped\b|\bbridged\b|wormhole|\bgold\b|^xaut|paxg|tether/i;

export function passesFloors(info: any, topCoinIds: Set<string> = new Set()): { ok: boolean; reason?: string } {
  const a = info?.data?.attributes ?? {};
  if (a.coingecko_coin_id && topCoinIds.has(a.coingecko_coin_id)) return { ok: false, reason: 'top 100 coin, not long tail' };
  if (/staked/i.test(String(a.name ?? ''))) return { ok: false, reason: 'staked SOL derivative' };
  if (NOT_MEMECOIN.test(String(a.name ?? '')) || NOT_MEMECOIN.test(String(a.symbol ?? ''))) return { ok: false, reason: 'stock, wrapped asset or commodity, not a memecoin' };
  if (!(Number(a.gt_score) >= FLOORS.gtScoreMin)) return { ok: false, reason: `GT score under ${FLOORS.gtScoreMin}` };
  const top10 = Number(a.holders?.distribution_percentage?.top_10);
  if (!(top10 <= FLOORS.top10HoldersPctMax)) return { ok: false, reason: `top 10 holders over ${FLOORS.top10HoldersPctMax}%` };
  return { ok: true };
}

function authority(v: unknown): 'revoked' | 'live' | 'unknown' {
  return v === 'no' ? 'revoked' : v === 'yes' ? 'live' : 'unknown';
}

export function cardFromInfo(c: Candidate, info: any, now: number): Card {
  const a = info?.data?.attributes ?? {};
  return {
    ...c,
    image: a.image_url ?? a.image?.small ?? null,
    gtScore: Math.round(Number(a.gt_score)),
    gtScoreDetails: a.gt_score_details ?? {},
    holders: Number(a.holders?.count ?? 0),
    top10Pct: Number(a.holders?.distribution_percentage?.top_10 ?? 0),
    developer: a.developer_address ?? null,
    mintAuthority: authority(a.mint_authority),
    freezeAuthority: authority(a.freeze_authority),
    sparkline: [],
    change7dPct: 0,
    fetchedAt: now,
  };
}

/**
 * Fills a card's history: a 7-day sparkline that ends at the window start (so the replay stays blind),
 * the replay window's 5-minute path, and the settlement medians at window start and end.
 */
export async function fillHistory(cg: CoinGecko, card: Card, windowStart: number, windowEnd: number): Promise<Card> {
  const [hourly, path, startMin, endMin] = await Promise.all([
    cg.ohlcv(card.pool, 'hour', { aggregate: 4, limit: 42, before: windowStart }),
    cg.ohlcv(card.pool, 'minute', { aggregate: 5, limit: 300, before: windowEnd + 60 }),
    cg.ohlcv(card.pool, 'minute', { aggregate: 1, limit: 30, before: windowStart + 60 }),
    cg.ohlcv(card.pool, 'minute', { aggregate: 1, limit: 30, before: windowEnd + 60 }),
  ]);
  const spark = hourly.map((c) => c[4]);
  const start = medianCloseAt(startMin, windowStart);
  const end = medianCloseAt(endMin, windowEnd);
  const series = path.filter((c) => c[0] >= windowStart && c[0] <= windowEnd).map((c) => [c[0], c[4]] as [number, number]);
  const lastTrade = endMin.at(-1)?.[0] ?? 0;
  const status: 'ok' | 'stale' | 'out' = !Number.isFinite(end) && !Number.isFinite(start) ? 'out' : windowEnd - lastTrade > 3600 ? 'stale' : 'ok';
  return {
    ...card,
    sparkline: spark,
    change7dPct: spark.length > 1 ? ((spark.at(-1)! - spark[0]) / spark[0]) * 100 : 0,
    replay: {
      start: Number.isFinite(start) ? start : (series[0]?.[1] ?? NaN),
      end: Number.isFinite(end) ? end : (series.at(-1)?.[1] ?? NaN),
      series,
      status,
    },
  };
}

/** Replay window: the 24 hours that ended 10 minutes before the slate was built, on whole minutes. */
export function replayWindow(builtAt: number): { start: number; end: number } {
  const end = Math.floor((builtAt - 600) / 60) * 60;
  return { start: end - 86_400, end };
}

export function slateId(ts: number): string {
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

/** Candles helper re-exported for tests. */
export type { Candle };
