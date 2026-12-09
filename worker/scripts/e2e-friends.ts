import { SIWS_DOMAIN } from '../src/auth.ts';
// Friend challenge end to end against the local API, with two throwaway test wallets (Ana hosts, Ben joins).
// Checks seat rules as it goes: no peeking at others' matches, no double joins, no picking out of turn.
import { createKeyPairSignerFromBytes, getBase64Encoder, getTransactionDecoder, getBase64EncodedWireTransaction, partiallySignTransaction, createSolanaRpc } from '@solana/kit';
import { generateKeyPairSync, sign } from 'node:crypto';
import assert from 'node:assert/strict';

const API = process.env.API ?? 'http://127.0.0.1:8787';
const SEND = process.env.SEND !== '0'; // SEND=0 skips devnet (server checks still run)
const rpc = createSolanaRpc('https://api.devnet.solana.com');
const raw = (k: any, t: any) => k.export({ format: 'der', type: t }).subarray(-32);

async function call(path: string, opts: any = {}, expect = 200) {
  const r = await fetch(API + path, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers ?? {}) } });
  const b = await r.json();
  if (r.status !== expect) throw new Error(`${path} expected ${expect}, got ${r.status} ${JSON.stringify(b)}`);
  return b;
}

async function wallet(name: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const signer = await createKeyPairSignerFromBytes(new Uint8Array(Buffer.concat([raw(privateKey, 'pkcs8'), raw(publicKey, 'spki')])));
  const { nonce, statement } = await call('/auth/nonce');
  const t = new Date();
  const msg = `${SIWS_DOMAIN} wants you to sign in with your Solana account:\n${signer.address}\n\n${statement}\n\nURI: dibs://\nVersion: 1\nChain ID: devnet\nNonce: ${nonce}\nIssued At: ${t.toISOString()}\nExpiration Time: ${new Date(+t + 60000).toISOString()}`;
  const { token } = await call('/auth/verify', { method: 'POST', body: JSON.stringify({ address: signer.address, signedMessage: Buffer.from(msg).toString('base64'), signature: sign(null, Buffer.from(msg), privateKey).toString('base64') }) });
  const headers = { authorization: `Bearer ${token}` };
  return {
    name,
    signer,
    get: (p: string, expect = 200) => call(p, { headers }, expect),
    post: (p: string, body: unknown = {}, expect = 200) => call(p, { method: 'POST', headers, body: JSON.stringify(body) }, expect),
  };
}
type W = Awaited<ReturnType<typeof wallet>>;

const ana = await wallet('Ana');
const ben = await wallet('Ben');
const eve = await wallet('Eve');

let m = await ana.post('/matches', { mode: 'replay', opponent: 'friend' });
assert.equal(m.status, 'waiting');
assert.equal(m.friend, true);
console.log('Ana opened challenge', m.id);

const invite = await call(`/invites/${m.id}`);
assert.equal(invite.open, true);
const page = await (await fetch(`${API}/j/${m.id}`)).text();
assert.match(page, new RegExp(`dibs://join/${m.id}`));

await ana.post(`/matches/${m.id}/join`, {}, 400); // can't accept your own
await ben.get(`/matches/${m.id}`, 403); // not seated yet
await ana.post(`/matches/${m.id}/pick`, { address: m.cards[0].address }, 409); // nobody to draft against yet
let b = await ben.post(`/matches/${m.id}/join`);
assert.equal(b.status, 'drafting');
assert.equal(b.host, false);
await eve.post(`/matches/${m.id}/join`, {}, 409); // seat taken
await eve.get(`/matches/${m.id}`, 403);
assert.equal((await call(`/invites/${m.id}`)).open, false);
console.log('Ben joined; Eve was turned away');

// Alternate picks, each player always seeing themselves as "you".
const players: Record<string, W> = { ana, ben };
let views: Record<string, any> = { ana: await ana.get(`/matches/${m.id}`), ben: b };
assert.deepEqual(views.ana.youPicks, views.ben.botPicks);
while (views.ana.status === 'drafting') {
  const who = views.ana.turn === 'you' ? 'ana' : 'ben';
  const other = who === 'ana' ? 'ben' : 'ana';
  assert.equal(views[other].turn, 'bot', 'both sides agree whose turn it is');
  const v = views[who];
  const taken = new Set([...v.youPicks, ...v.botPicks]);
  const card = v.cards.filter((c: any) => !taken.has(c.address))[who === 'ana' ? 0 : 1];
  await players[other].post(`/matches/${m.id}/pick`, { address: card.address }, 409); // out of turn
  views[who] = await players[who].post(`/matches/${m.id}/pick`, { address: card.address });
  views[other] = await players[other].get(`/matches/${m.id}`);
}
const sym = (a: string) => views.ana.cards.find((c: any) => c.address === a).symbol;
console.log('Ana:', views.ana.youPicks.map(sym).join(' '), '| Ben:', views.ben.youPicks.map(sym).join(' '));
assert.equal(views.ana.youPicks.length, 5);
assert.equal(views.ben.youPicks.length, 5);

async function lock(w: W) {
  const { value: bh } = await rpc.getLatestBlockhash().send();
  const req = await w.post(`/matches/${m.id}/lock`, { blockhash: bh.blockhash, lastValidBlockHeight: Number(bh.lastValidBlockHeight) });
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(req.transaction));
  const wire = getBase64EncodedWireTransaction(await partiallySignTransaction([w.signer.keyPair], tx));
  if (SEND) await rpc.sendTransaction(wire, { encoding: 'base64' }).send();
  return w.post(`/matches/${m.id}/submit`, { signedTransaction: wire });
}

const a = await lock(ana);
assert.equal(a.status, 'locked');
assert.equal(a.opponentLocked, false);
await ana.post(`/matches/${m.id}/lock`, { blockhash: '1', lastValidBlockHeight: 1 }, 409); // no second lock
assert.equal((await ben.get(`/matches/${m.id}`)).opponentLocked, true);
console.log('Ana locked:', a.lock.explorer);
const done = await lock(ben);
assert.equal(done.status, 'settled');
console.log('Ben locked:', done.lock.explorer);

const anaView = await ana.get(`/matches/${m.id}`);
const r = anaView.result;
assert.equal(done.result.youTotal, r.botTotal, 'Ben sees the mirror image of Ana’s result');
assert.equal(done.result.outcome, r.outcome === 'win' ? 'loss' : r.outcome === 'loss' ? 'win' : 'draw');
assert.equal(done.race === undefined, true);
console.log(`Full time: Ana ${r.youTotal} – ${r.botTotal} Ben (Ana ${r.outcome})`);

const mine = (await ben.get('/me/matches')).matches.find((x: any) => x.id === m.id);
assert.equal(mine.outcome, done.result.outcome);
assert.equal(mine.opponent_name, (await call(`/invites/${m.id}`)).host);
const board = (await call('/leaderboard')).entries.map((e: any) => e.address);
assert.ok(board.includes(ana.signer.address) && board.includes(ben.signer.address), 'both players on the leaderboard');
const wa = (await ana.get('/me/widget')).match;
const wb = (await ben.get('/me/widget')).match;
assert.equal(wa.kind, 'result');
assert.equal(wa.you, wb.them, 'widget shows each player their own side');
console.log(`Widget: Ana sees ${wa.kind} ${wa.you} vs ${wa.opponentCode} ${wa.them}`);
console.log('Both on the leaderboard. All friend-challenge checks passed.');
