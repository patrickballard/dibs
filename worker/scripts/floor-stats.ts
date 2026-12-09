import { CoinGecko } from '../src/coingecko.ts';
import { parseCandidates } from '../src/slate.ts';
const cg = new CoinGecko(process.env.COINGECKO_API_KEY!);
const pages = []; for (let p = 1; p <= 8; p++) pages.push(await cg.megafilter(p));
const cands = parseCandidates(pages); console.log('long-tail candidates over 8 pages:', cands.length);
const rows = [];
for (const c of cands.slice(0, 70)) { const a = (await cg.tokenInfo(c.address)).data.attributes;
  rows.push({ s: c.symbol, mint: a.mint_authority, freeze: a.freeze_authority, gt: Math.round(a.gt_score), top10: Number(a.holders?.distribution_percentage?.top_10) }); }
const tally = (k: string) => rows.reduce((m: any, r: any) => (m[r[k]] = (m[r[k]] ?? 0) + 1, m), {});
console.log('mint:', tally('mint'), 'freeze:', tally('freeze'));
const pass = (r: any, top: number, gt: number) => r.gt >= gt && r.top10 <= top;
for (const [top, gt] of [[50,50],[60,50],[60,40]]) console.log(`top10<=${top} gt>=${gt}: ${rows.filter(r => pass(r, top, gt)).length}, + freeze revoked: ${rows.filter(r => pass(r, top, gt) && r.freeze==='no').length}, + mint+freeze revoked: ${rows.filter(r => pass(r, top, gt) && r.freeze==='no' && r.mint==='no').length}`);
console.log('calls', cg.calls);
