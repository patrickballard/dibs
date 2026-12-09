// Thin CoinGecko Pro API client (onchain / GeckoTerminal endpoints).
// The API key only ever lives in the Worker's secrets; the app never sees it.

import type { Candle } from './scoring.ts';
import { FLOORS } from './slate.ts';

const BASE = 'https://pro-api.coingecko.com/api/v3';
export const NETWORK = 'solana';

export class CoinGecko {
  calls = 0;
  private key: string;
  private fetcher: typeof fetch;
  constructor(key: string, fetcher: typeof fetch = (input, init) => fetch(input, init)) {
    this.key = key;
    this.fetcher = fetcher;
  }

  async get<T = any>(path: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<T> {
    const url = new URL(BASE + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
    for (let attempt = 0; attempt < 3; attempt++) {
      this.calls++;
      const res = await this.fetcher(url.toString(), { headers: { 'x-cg-pro-api-key': this.key, accept: 'application/json' } });
      if (res.ok) return (await res.json()) as T;
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        continue;
      }
      throw new Error(`CoinGecko ${res.status} on ${path}: ${(await res.text()).slice(0, 200)}`);
    }
    throw new Error(`CoinGecko retries exhausted on ${path}`);
  }

  /** Long-tail pool discovery with visible floors. */
  megafilter(page: number) {
    return this.get('/onchain/pools/megafilter', {
      networks: NETWORK,
      reserve_in_usd_min: FLOORS.liquidityUsdMin,
      h24_volume_usd_min: FLOORS.volume24hUsdMin,
      pool_created_hour_min: FLOORS.poolAgeHoursMin,
      tx_count_min: FLOORS.trades24hMin,
      tx_count_duration: '24h',
      sort: 'h24_volume_usd_desc',
      include: 'base_token',
      page,
    });
  }

  /** CoinGecko ids of the top N coins by market cap: these are "majors", not long tail. */
  async topCoinIds(n = 100): Promise<Set<string>> {
    const list = await this.get<Array<{ id: string }>>('/coins/markets', { vs_currency: 'usd', order: 'market_cap_desc', per_page: n, page: 1 });
    return new Set(list.map((c) => c.id));
  }

  tokenInfo(address: string) {
    return this.get(`/onchain/networks/${NETWORK}/tokens/${address}/info`);
  }

  /** Up to 100 token prices in one call. */
  tokenPrices(addresses: string[]) {
    return this.get<{ data: { attributes: { token_prices: Record<string, string>; total_reserve_in_usd?: Record<string, string> } } }>(
      `/onchain/simple/networks/${NETWORK}/token_price/${addresses.join(',')}`,
      { include_total_reserve_in_usd: true, include_24hr_price_change: true },
    );
  }

  /** Pool OHLCV for the base token, oldest first. */
  async ohlcv(pool: string, timeframe: 'minute' | 'hour' | 'day', opts: { aggregate?: number; limit?: number; before?: number } = {}): Promise<Candle[]> {
    const d = await this.get(`/onchain/networks/${NETWORK}/pools/${pool}/ohlcv/${timeframe}`, {
      aggregate: opts.aggregate,
      limit: opts.limit,
      before_timestamp: opts.before,
      currency: 'usd',
      token: 'base',
    });
    const list: Candle[] = d?.data?.attributes?.ohlcv_list ?? [];
    return [...list].sort((a, b) => a[0] - b[0]);
  }

  /** Liquidity add/remove events (PumpSwap and Meteora DAMM v2 pools only). */
  liquidityEvents(pool: string) {
    return this.get(`/onchain/networks/${NETWORK}/pools/${pool}/liquidity_events`);
  }
}

export const ATTRIBUTION = {
  price: { text: 'Price data by CoinGecko', url: 'https://www.coingecko.com/en/api' },
  onchain: { text: 'On-chain data provided by GeckoTerminal', url: 'https://www.geckoterminal.com' },
};
