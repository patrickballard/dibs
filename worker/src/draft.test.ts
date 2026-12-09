import { test } from 'node:test';
import assert from 'node:assert/strict';
import { botPick, lineupHash, pickOrder, runBot, validateYourPick, whoseTurn, type DraftCard } from './draft.ts';

const cards: DraftCard[] = Array.from({ length: 12 }, (_, i) => ({
  address: `T${i}`,
  symbol: `T${i}`,
  change7dPct: i * 3 - 10,
  liquidityUsd: 1_000_000 - i * 50_000,
  gtScore: 50 + i,
}));

test('snake order alternates and reverses each round', () => {
  assert.deepEqual(pickOrder('you').slice(0, 6), ['you', 'bot', 'bot', 'you', 'you', 'bot']);
  assert.equal(pickOrder('bot').length, 10);
});

test('whose turn follows the snake and ends after 10 picks', () => {
  assert.equal(whoseTurn('you', 0, 0), 'you');
  assert.equal(whoseTurn('you', 1, 0), 'bot');
  assert.equal(whoseTurn('you', 1, 2), 'you');
  assert.equal(whoseTurn('you', 5, 5), null);
});

test('bot personalities pick by their rule', () => {
  assert.equal(botPick('mo', cards, 's').address, 'T11'); // best 7d change
  assert.equal(botPick('wendy', cards, 's').address, 'T0'); // deepest liquidity
  assert.equal(botPick('dan', cards, 's').address, botPick('dan', cards, 's').address); // deterministic
});

test('runBot stops on your turn and never takes a claimed token', () => {
  const bot = runBot('mo', 'you', cards, ['T11'], [], 'seed');
  assert.equal(bot.length, 2);
  assert.ok(!bot.includes('T11'));
  assert.equal(whoseTurn('you', 1, bot.length), 'you');
});

test('a full draft gives each side 5 distinct tokens', () => {
  let you: string[] = [];
  let bot = runBot('wendy', 'bot', cards, you, [], 'm1');
  while (whoseTurn('bot', you.length, bot.length) !== null) {
    const taken = new Set([...you, ...bot]);
    const next = cards.find((c) => !taken.has(c.address))!.address;
    assert.equal(validateYourPick('bot', cards, you, bot, next), null);
    you = [...you, next];
    bot = runBot('wendy', 'bot', cards, you, bot, 'm1');
  }
  assert.equal(you.length, 5);
  assert.equal(bot.length, 5);
  assert.equal(new Set([...you, ...bot]).size, 10);
});

test('validation rejects taken, off-slate and out-of-turn picks', () => {
  assert.match(validateYourPick('you', cards, [], [], 'NOPE')!, /not on today/);
  assert.match(validateYourPick('you', cards, [], ['T1'], 'T1')!, /not your turn|already/);
  assert.match(validateYourPick('bot', cards, [], [], 'T1')!, /not your turn/);
});

test('lineup hash is stable and order-sensitive', async () => {
  const a = await lineupHash('m', ['a', 'b'], ['c']);
  assert.equal(a, await lineupHash('m', ['a', 'b'], ['c']));
  assert.notEqual(a, await lineupHash('m', ['b', 'a'], ['c']));
  assert.equal(a.length, 64);
});
