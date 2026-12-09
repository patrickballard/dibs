import { SIWS_DOMAIN } from '../src/auth.ts';
// End-to-end judge path against the local API with a throwaway test wallet.
import { createKeyPairSignerFromBytes, getBase64Encoder, getTransactionDecoder, getBase64EncodedWireTransaction, partiallySignTransaction, createSolanaRpc, lamports, address } from '@solana/kit';
import { readFileSync } from 'node:fs';
import { generateKeyPairSync, sign } from 'node:crypto';
const API = 'http://127.0.0.1:8787';
const raw = (k: any, t: any) => k.export({ format: 'der', type: t }).subarray(-32);
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const player = await createKeyPairSignerFromBytes(new Uint8Array(Buffer.concat([raw(privateKey, 'pkcs8'), raw(publicKey, 'spki')])));
const j = async (path: string, opts: any = {}) => { const r = await fetch(API + path, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers ?? {}) } }); const b = await r.json(); if (!r.ok) throw new Error(`${path} ${r.status} ${JSON.stringify(b)}`); return b; };

// sponsor needs devnet SOL
const sponsorB64 = readFileSync('.dev.vars', 'utf8').match(/SPONSOR_SECRET=(.*)/)![1].trim();
const sponsor = await createKeyPairSignerFromBytes(new Uint8Array(Buffer.from(sponsorB64, 'base64')));
const rpc = createSolanaRpc('https://api.devnet.solana.com');
const bal = (await rpc.getBalance(sponsor.address).send()).value;
console.log('sponsor', sponsor.address, 'devnet balance', Number(bal) / 1e9);

const { nonce, statement } = await j('/auth/nonce');
const now = new Date();
const msg = `${SIWS_DOMAIN} wants you to sign in with your Solana account:\n${player.address}\n\n${statement}\n\nURI: dibs://\nVersion: 1\nChain ID: devnet\nNonce: ${nonce}\nIssued At: ${now.toISOString()}\nExpiration Time: ${new Date(+now + 60000).toISOString()}`;
const sig = sign(null, Buffer.from(msg), privateKey);
const { token } = await j('/auth/verify', { method: 'POST', body: JSON.stringify({ address: player.address, signedMessage: Buffer.from(msg).toString('base64'), signature: sig.toString('base64') }) });
console.log('signed in');
const auth = { authorization: `Bearer ${token}` };
let m = await j('/matches', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'replay', opponent: 'mo' }) });
console.log('match', m.id, 'first:', m.first, 'bot already took', m.botPicks.length);
while (m.status === 'drafting') {
  const taken = new Set([...m.youPicks, ...m.botPicks]);
  const pick = m.cards.filter((c: any) => !taken.has(c.address)).sort((a: any, b: any) => b.gtScore - a.gtScore)[0];
  m = await j(`/matches/${m.id}/pick`, { method: 'POST', headers: auth, body: JSON.stringify({ address: pick.address }) });
}
const sym = (a: string) => m.cards.find((c: any) => c.address === a).symbol;
console.log('you:', m.youPicks.map(sym).join(' '), '| bot:', m.botPicks.map(sym).join(' '));
const { value: bh } = await rpc.getLatestBlockhash().send();
const lock = await j(`/matches/${m.id}/lock`, { method: 'POST', headers: auth, body: JSON.stringify({ blockhash: bh.blockhash, lastValidBlockHeight: Number(bh.lastValidBlockHeight) }) });
console.log('memo:', lock.memo);
const tx = getTransactionDecoder().decode(getBase64Encoder().encode(lock.transaction));
const signed = await partiallySignTransaction([player.keyPair], tx);
const wire = getBase64EncodedWireTransaction(signed);
if (bal > 10_000n) { const s = await rpc.sendTransaction(wire, { encoding: 'base64' }).send(); console.log('sent to devnet', s); }
else console.log('sponsor has no devnet SOL yet: skipping the network send, server checks still run');
m = await j(`/matches/${m.id}/submit`, { method: 'POST', headers: auth, body: JSON.stringify({ signedTransaction: wire }) });
console.log('locked:', m.lock.explorer);
const r = m.result;
console.log(`result: ${r.outcome.toUpperCase()} ${r.youTotal} - ${r.botTotal}`, r.tiebreak ?? '');
for (const p of r.you) console.log('  you', p.symbol.padEnd(9), p.points);
for (const p of r.bot) console.log('  bot', p.symbol.padEnd(9), p.points);
console.log('race path points per token:', r.race.you[0].path.length);
console.log('leaderboard:', JSON.stringify((await j('/leaderboard')).entries));
