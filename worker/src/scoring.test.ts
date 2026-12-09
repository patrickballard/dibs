import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, median, medianCloseAt, racePath, scorePick, tokenPoints, type Candle } from './scoring.ts';

test('median ignores junk and handles even counts', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([NaN, 0, -1, 5]), 5);
  assert.ok(Number.isNaN(median([])));
});

test('tokenPoints is log-based and capped', () => {
  assert.equal(tokenPoints(1, 1), 0);
  assert.equal(tokenPoints(1, Math.E ** 0.1), 10); // +10.5% move = +10 points
  assert.equal(tokenPoints(1, 9), 70); // +800% pump is capped
  assert.equal(tokenPoints(1, 0.29), -70); // -71% dump is floored
  assert.equal(tokenPoints(0, 1), 0); // missing start never invents points
});

test('a +x% and the matching -x% in log space cancel', () => {
  assert.equal(tokenPoints(1, 1.2) + tokenPoints(1.2, 1), 0);
});

test('medianCloseAt uses only the window ending at the timestamp', () => {
  const candles: Candle[] = [];
  for (let i = 0; i < 30; i++) candles.push([1000 + i * 60, 0, 0, 0, i < 20 ? 1 : 100, 0]);
  // window of 15 minutes ending at the 15th candle contains only closes of 1
  assert.equal(medianCloseAt(candles, 1000 + 14 * 60), 1);
  // a single wick inside the window does not move the median
  candles[10][4] = 1000;
  assert.equal(medianCloseAt(candles, 1000 + 14 * 60), 1);
});

test('out picks score the floor, stale picks score normally', () => {
  assert.equal(scorePick({ address: 'a', symbol: 'A', start: 1, end: 2, status: 'out' }).points, -70);
  assert.equal(scorePick({ address: 'a', symbol: 'A', start: 1, end: 1.1, status: 'stale' }).points, 9.5);
});

test('decide: totals, then best pick, then fewer negatives, then draw', () => {
  const mk = (pts: number[]) => pts.map((p, i) => ({ address: `${i}`, symbol: `${i}`, start: 1, end: 1, points: p, status: 'ok' as const }));
  assert.equal(decide(mk([10, 5]), mk([3, 3])).outcome, 'win');
  const t1 = decide(mk([20, -5]), mk([10, 5]));
  assert.equal(t1.outcome, 'win');
  assert.equal(t1.tiebreak, 'best single pick');
  const t2 = decide(mk([10, 5, 0]), mk([10, 10, -5]));
  assert.equal(t2.outcome, 'win');
  assert.equal(t2.tiebreak, 'fewer negative picks');
  assert.equal(decide(mk([10, 5]), mk([10, 5])).outcome, 'draw');
});

test('racePath ends exactly on the settled score', () => {
  const p = racePath(1, [[1, 1.1], [2, 1.3], [3, 1.25]], 1.2);
  assert.equal(p.at(-1)![1], tokenPoints(1, 1.2));
});
