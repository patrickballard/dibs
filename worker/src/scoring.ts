// Dibs scoring engine. Pure functions, no I/O, so every number can be re-derived and tested.
//
// Per-token points = clamp(round1(100 * ln(end / start)), -70, +70)
//   - ln() makes +x% and -x% moves symmetric in "log space" and stops one +800% pump deciding a match.
//   - The clamp caps a single pick at roughly +100% / -50% of price move.
// Start and end prices are each the median of the 15 one-minute closes ending at that moment,
// taken from one fixed pool per token, so a single wick cannot decide a result.

export const MAX_POINTS = 70;
export const MEDIAN_WINDOW_MINUTES = 15;

export type Candle = [ts: number, open: number, high: number, low: number, close: number, volume: number];

export function median(values: number[]): number {
  const v = values.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (v.length === 0) return NaN;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** Median close of the candles whose timestamp is in (atTs - window, atTs]. */
export function medianCloseAt(candles: Candle[], atTs: number, windowMinutes = MEDIAN_WINDOW_MINUTES): number {
  const from = atTs - windowMinutes * 60;
  const closes = candles.filter((c) => c[0] > from && c[0] <= atTs).map((c) => c[4]);
  return median(closes);
}

export function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

export function tokenPoints(start: number, end: number): number {
  if (!(start > 0) || !(end > 0)) return 0;
  const raw = 100 * Math.log(end / start);
  return round1(Math.max(-MAX_POINTS, Math.min(MAX_POINTS, raw)));
}

export type PickStatus = 'ok' | 'stale' | 'out';

export interface PickResult {
  address: string;
  symbol: string;
  start: number;
  end: number;
  points: number;
  status: PickStatus;
}

/** "Out" (pool dead or liquidity pulled) scores the floor; "stale" scores from its last valid close. */
export function scorePick(p: { address: string; symbol: string; start: number; end: number; status?: PickStatus }): PickResult {
  const status = p.status ?? 'ok';
  const points = status === 'out' ? -MAX_POINTS : tokenPoints(p.start, p.end);
  return { address: p.address, symbol: p.symbol, start: p.start, end: p.end, points, status };
}

export function teamTotal(picks: PickResult[]): number {
  return round1(picks.reduce((s, p) => s + p.points, 0));
}

export type Outcome = 'win' | 'loss' | 'draw';

/**
 * Head-to-head result. Ties break on: higher best single pick, then fewer negative picks, then a draw.
 */
export function decide(a: PickResult[], b: PickResult[]): { a: number; b: number; outcome: Outcome; tiebreak?: string } {
  const ta = teamTotal(a);
  const tb = teamTotal(b);
  if (ta !== tb) return { a: ta, b: tb, outcome: ta > tb ? 'win' : 'loss' };
  const bestA = Math.max(...a.map((p) => p.points));
  const bestB = Math.max(...b.map((p) => p.points));
  if (bestA !== bestB) return { a: ta, b: tb, outcome: bestA > bestB ? 'win' : 'loss', tiebreak: 'best single pick' };
  const negA = a.filter((p) => p.points < 0).length;
  const negB = b.filter((p) => p.points < 0).length;
  if (negA !== negB) return { a: ta, b: tb, outcome: negA < negB ? 'win' : 'loss', tiebreak: 'fewer negative picks' };
  return { a: ta, b: tb, outcome: 'draw' };
}

/**
 * Score path for the replay race: points for each sample along the window,
 * using the same formula as settlement, so the race ends exactly on the settled score.
 */
export function racePath(start: number, series: Array<[number, number]>, end: number): Array<[number, number]> {
  const path = series.map(([ts, close]) => [ts, tokenPoints(start, close)] as [number, number]);
  if (path.length) path[path.length - 1] = [path[path.length - 1][0], tokenPoints(start, end)];
  return path;
}
