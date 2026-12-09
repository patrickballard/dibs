import { SIWS_DOMAIN } from '../src/auth.ts';
// Test helper: plays the other seat of a friend challenge with a throwaway wallet, so one emulator can
// test the whole flow. It is a script calling the API, not a feature of the app.
//   node scripts/friend-bot.ts join <matchId>   accept someone's challenge, then draft and lock
//   node scripts/friend-bot.ts host             open a challenge, print its link, then draft and lock
import { createKeyPairSignerFromBytes, getBase64Encoder, getTransactionDecoder, getBase64EncodedWireTransaction, partiallySignTransaction, createSolanaRpc } from '@solana/kit';
import { generateKeyPairSync, sign } from 'node:crypto';

const API = process.env.API ?? 'http://127.0.0.1:8787';
const rpc = createSolanaRpc('https://api.devnet.solana.com');
const raw = (k: any, t: any) => k.export({ format: 'der', type: t }).subarray(-32);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const [mode, arg] = process.argv.slice(2);

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const me = await createKeyPairSignerFromBytes(new Uint8Array(Buffer.concat([raw(privateKey, 'pkcs8'), raw(publicKey, 'spki')])));
async function call(path: string, body?: unknown, token?: string) {
  const r = await fetch(API + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const b = await r.json();
  if (!r.ok) throw new Error(`${path}: ${b.error}`);
  return b;
}
const { nonce, statement } = await call('/auth/nonce');
const t = new Date();
const msg = `${SIWS_DOMAIN} wants you to sign in with your Solana account:\n${me.address}\n\n${statement}\n\nURI: dibs://\nVersion: 1\nChain ID: devnet\nNonce: ${nonce}\nIssued At: ${t.toISOString()}\nExpiration Time: ${new Date(+t + 60000).toISOString()}`;
const { token } = await call('/auth/verify', { address: me.address, signedMessage: Buffer.from(msg).toString('base64'), signature: sign(null, Buffer.from(msg), privateKey).toString('base64') });
const api = (p: string, body?: unknown) => call(p, body, token);

let m = mode === 'host' ? await api('/matches', { mode: 'replay', opponent: 'friend' }) : await api(`/matches/${arg}/join`, {});
console.log(mode === 'host' ? `hosting ${m.id}\ninvite: ${API}/j/${m.id}\ndeep link: dibs://join/${m.id}` : `joined ${m.id} as ${me.address.slice(0, 4)}…`);
const sym = (a: string) => m.cards.find((c: any) => c.address === a)?.symbol;

for (;;) {
  m = await api(`/matches/${m.id}`);
  if (m.status === 'drafting' && m.turn === 'you') {
    await sleep(2500); // feel like a person
    const taken = new Set([...m.youPicks, ...m.botPicks]);
    const pick = m.cards.filter((c: any) => !taken.has(c.address)).sort((a: any, b: any) => b.change7dPct - a.change7dPct)[0];
    m = await api(`/matches/${m.id}/pick`, { address: pick.address });
    console.log('picked', pick.symbol);
  } else if (m.status === 'lockable') {
    const { value: bh } = await rpc.getLatestBlockhash().send();
    const req = await api(`/matches/${m.id}/lock`, { blockhash: bh.blockhash, lastValidBlockHeight: Number(bh.lastValidBlockHeight) });
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(req.transaction));
    const wire = getBase64EncodedWireTransaction(await partiallySignTransaction([me.keyPair], tx));
    await rpc.sendTransaction(wire, { encoding: 'base64' }).send();
    m = await api(`/matches/${m.id}/submit`, { signedTransaction: wire });
    console.log('locked', m.lock.explorer);
  } else if (m.status === 'settled') {
    console.log(`full time: me ${m.result.youTotal} vs them ${m.result.botTotal} (${m.result.outcome}). mine: ${m.youPicks.map(sym).join(' ')}`);
    break;
  }
  await sleep(1500);
}
