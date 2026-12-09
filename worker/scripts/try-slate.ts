// Dry run: build today's slate against the live API and print it. Key comes from the env, never from code.
import { CoinGecko } from '../src/coingecko.ts';
import { DISCOVERY_PAGES, CANDIDATES, SLATE_SIZE, cardFromInfo, fillHistory, parseCandidates, passesFloors, replayWindow } from '../src/slate.ts';
import { tokenPoints } from '../src/scoring.ts';
const key = process.env.COINGECKO_API_KEY; if (!key) throw new Error('COINGECKO_API_KEY missing');
const cg = new CoinGecko(key);
const pages = []; for (let p = 1; p <= DISCOVERY_PAGES; p++) pages.push(await cg.megafilter(p));
const cands = parseCandidates(pages).slice(0, CANDIDATES);
console.log(`candidates after long-tail filter: ${cands.length}`);
const now = Math.floor(Date.now() / 1000); const w = replayWindow(now);
const top = await cg.topCoinIds();
const cards = []; const rejected: Record<string, number> = {};
for (const c of cands) {
  if (cards.length >= SLATE_SIZE) break;
  const info = await cg.tokenInfo(c.address); const f = passesFloors(info, top);
  if (!f.ok) { rejected[f.reason!] = (rejected[f.reason!] ?? 0) + 1; continue; }
  cards.push(cardFromInfo(c, info, now));
}
console.log(`passed floors: ${cards.length}`, 'rejections:', rejected);
const full = await Promise.all(cards.map((c) => fillHistory(cg, c, w.start, w.end)));
for (const c of full) console.log(`${c.symbol.padEnd(10)} gt=${c.gtScore} liq=${Math.round(c.liquidityUsd/1e3)}k top10=${c.top10Pct.toFixed(0)}% spark=${c.sparkline.length} path=${c.replay!.series.length} start=${c.replay!.start.toPrecision(4)} end=${c.replay!.end.toPrecision(4)} pts=${tokenPoints(c.replay!.start, c.replay!.end)} ${c.replay!.status}`);
console.log(`API calls used: ${cg.calls}`);
