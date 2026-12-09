// Snake draft between you and one bot manager. Each token can be claimed once.
// Bots only see what you see on the cards (never the hidden replay window), so they can't cheat.

export const ROUNDS = 5;
export type Side = 'you' | 'bot';

export interface BotProfile {
  id: string;
  name: string;
  code: string; // 3-letter team code on the scoreboard
  style: string; // one line shown in the app
}

export const BOTS: BotProfile[] = [
  { id: 'mo', name: 'Momentum Mo', code: 'MO', style: 'Chases whatever ran hardest this week.' },
  { id: 'wendy', name: 'Whale Wendy', code: 'WEN', style: 'Only trusts deep liquidity.' },
  { id: 'dan', name: 'Dart Dan', code: 'DAN', style: 'Throws darts. Sometimes hits.' },
];

export interface DraftCard {
  address: string;
  symbol: string;
  change7dPct: number;
  liquidityUsd: number;
  gtScore: number;
}

/** Snake order for 2 managers: A B B A A B B A A B. */
export function pickOrder(first: Side, rounds = ROUNDS): Side[] {
  const other: Side = first === 'you' ? 'bot' : 'you';
  const order: Side[] = [];
  for (let r = 0; r < rounds; r++) order.push(...(r % 2 === 0 ? [first, other] : [other, first]));
  return order;
}

export function whoseTurn(first: Side, youCount: number, botCount: number): Side | null {
  const order = pickOrder(first);
  const n = youCount + botCount;
  return n >= order.length ? null : order[n];
}

/** Deterministic PRNG so a bot's picks can be re-derived from the match id. */
export function seeded(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function botPick(botId: string, available: DraftCard[], seed: string): DraftCard {
  if (available.length === 0) throw new Error('no cards left');
  const rand = seeded(`${seed}:${available.length}`);
  const by = (f: (c: DraftCard) => number) => [...available].sort((a, b) => f(b) - f(a));
  switch (botId) {
    case 'mo':
      return by((c) => c.change7dPct)[0];
    case 'wendy':
      return by((c) => c.liquidityUsd)[0];
    default: {
      // Dart Dan: random, but leans slightly toward higher GT scores
      const weights = available.map((c) => 1 + Math.max(0, c.gtScore - 50) / 25);
      let r = rand() * weights.reduce((a, b) => a + b, 0);
      for (let i = 0; i < available.length; i++) if ((r -= weights[i]) <= 0) return available[i];
      return available[available.length - 1];
    }
  }
}

/** Runs bot picks until it's your turn or the draft is over. Returns the bot's new picks. */
export function runBot(
  botId: string,
  first: Side,
  cards: DraftCard[],
  youPicks: string[],
  botPicks: string[],
  seed: string,
): string[] {
  const bot = [...botPicks];
  while (whoseTurn(first, youPicks.length, bot.length) === 'bot') {
    const taken = new Set([...youPicks, ...bot]);
    bot.push(botPick(botId, cards.filter((c) => !taken.has(c.address)), `${seed}:${bot.length}`).address);
  }
  return bot;
}

/** `side` is whose pick this is: 'you' (the host) or 'bot' (the bot or the invited friend). */
export function validateYourPick(first: Side, cards: DraftCard[], youPicks: string[], botPicks: string[], address: string, side: Side = 'you'): string | null {
  if (whoseTurn(first, youPicks.length, botPicks.length) !== side) return 'It is not your turn.';
  if (!cards.some((c) => c.address === address)) return 'That token is not on today’s slate.';
  if (youPicks.includes(address) || botPicks.includes(address)) return 'Someone already called dibs on that token.';
  return null;
}

/** sha256 of the lineup, hex. This is what goes onchain in the lock memo. */
export async function lineupHash(matchId: string, you: string[], bot: string[]): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify({ matchId, you, bot }));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
