import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onePerTicker, passesFloors } from './slate.ts';

const info = (name: string, extra: Record<string, unknown> = {}) => ({
  data: { attributes: { name, gt_score: 80, holders: { distribution_percentage: { top_10: '20' } }, ...extra } },
});

test('memecoins with good scouting pass', () => {
  assert.equal(passesFloors(info('STONK')).ok, true);
  assert.equal(passesFloors(info('TheMuskToken')).ok, true);
});

test('stocks, wrapped majors and commodities are not long-tail memecoins', () => {
  for (const name of ['SpaceX - Backpack Securities', 'Circle xStock', 'Tesla Tokenized Stock', 'Ondo Global Markets', 'Wrapped NEAR fungible token', 'Tether Gold', 'XAUt0']) {
    assert.equal(passesFloors(info(name)).ok, false, name);
  }
});

test('majors, staked SOL, low scores and whale-heavy tokens are out', () => {
  assert.equal(passesFloors(info('Jupiter', { coingecko_coin_id: 'jupiter' }), new Set(['jupiter'])).ok, false);
  assert.equal(passesFloors(info('Jito Staked SOL')).ok, false);
  assert.equal(passesFloors(info('Meh', { gt_score: 40 })).ok, false);
  assert.equal(passesFloors(info('Whale', { holders: { distribution_percentage: { top_10: '75' } } })).ok, false);
});

test('copycat tickers collapse to the deepest pool', () => {
  const c = (address: string, symbol: string, liquidityUsd: number) => ({ address, symbol, name: symbol, pool: 'p' + address, dex: 'x', poolCreatedAt: '', liquidityUsd, volume24hUsd: 0, buys24h: 0, sells24h: 0, fdvUsd: 0 });
  const out = onePerTicker([c('a', 'UBF', 50_000), c('b', 'MUSK', 90_000), c('c', 'ubf', 400_000), c('d', 'UBF', 10_000)]);
  assert.deepEqual(out.map((x) => x.address), ['b', 'c']);
});
