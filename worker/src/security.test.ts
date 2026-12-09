import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  createKeyPairSignerFromBytes,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionDecoder,
  partiallySignTransaction,
} from '@solana/kit';
import { issueSession, readSession, verifySiws, SIWS_DOMAIN } from './auth.ts';
import { buildLockTx, verifyLockTx } from './solana.ts';

const raw = (k: any, t: 'pkcs8' | 'spki') => k.export({ format: 'der', type: t }).subarray(-32);
function keypair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privateKey, bytes: new Uint8Array(Buffer.concat([raw(privateKey, 'pkcs8'), raw(publicKey, 'spki')])) };
}
const BLOCKHASH = '4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM';

function siwsMessage(addr: string, nonce: string, domain = SIWS_DOMAIN, expires = new Date(Date.now() + 60_000)) {
  return `${domain} wants you to sign in with your Solana account:\n${addr}\n\nSign in to Dibs.\n\nURI: dibs://\nVersion: 1\nChain ID: devnet\nNonce: ${nonce}\nIssued At: ${new Date().toISOString()}\nExpiration Time: ${expires.toISOString()}`;
}

async function siwsInput(signerKp = keypair(), claimed?: string, msgOpts: { domain?: string; expires?: Date } = {}) {
  const signer = await createKeyPairSignerFromBytes(signerKp.bytes);
  const addr = claimed ?? signer.address;
  const msg = siwsMessage(addr, 'nonce123', msgOpts.domain, msgOpts.expires);
  return {
    address: addr,
    signedMessage: Buffer.from(msg).toString('base64'),
    signature: sign(null, Buffer.from(msg), signerKp.privateKey).toString('base64'),
  };
}

test('SIWS: a valid signature with a fresh nonce signs in', async () => {
  const res = await verifySiws(await siwsInput(), async () => true);
  assert.equal(res.ok, true);
});

test('SIWS: a used or unknown nonce is refused', async () => {
  const res = await verifySiws(await siwsInput(), async () => false);
  assert.equal(res.ok, false);
});

test('SIWS: signing for another wallet address is refused', async () => {
  const victim = await createKeyPairSignerFromBytes(keypair().bytes);
  const res = await verifySiws(await siwsInput(keypair(), victim.address), async () => true);
  assert.equal(res.ok, false);
});

test('SIWS: wrong domain and expired messages are refused', async () => {
  assert.equal((await verifySiws(await siwsInput(keypair(), undefined, { domain: 'evil.app' }), async () => true)).ok, false);
  assert.equal((await verifySiws(await siwsInput(keypair(), undefined, { expires: new Date(Date.now() - 1000) }), async () => true)).ok, false);
});

test('sessions: tampered and expired tokens are refused', async () => {
  const t = await issueSession('secret', 'Addr1');
  assert.equal(await readSession('secret', t), 'Addr1');
  assert.equal(await readSession('other-secret', t), null);
  assert.equal(await readSession('secret', t.replace('Addr1', 'Addr2')), null);
  assert.equal(await readSession('secret', t, Date.now() + 31 * 24 * 3600 * 1000), null);
});

async function lockFixture() {
  const sponsorKp = keypair();
  const playerKp = keypair();
  const player = await createKeyPairSignerFromBytes(playerKp.bytes);
  const sponsorB64 = Buffer.from(sponsorKp.bytes).toString('base64');
  const built = await buildLockTx(sponsorB64, player.address, 'dibs:v1:m1:abc', BLOCKHASH, 1000);
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(built.tx));
  return { built, tx, player, sponsorB64 };
}

test('lock: the wallet-signed issued transaction is accepted', async () => {
  const { built, tx, player } = await lockFixture();
  const signed = await partiallySignTransaction([player.keyPair], tx);
  const sig = await verifyLockTx(getBase64EncodedWireTransaction(signed), built.messageB64, player.address, built.sponsor);
  assert.ok(sig.length > 60);
});

test('lock: a transaction without the wallet signature is refused', async () => {
  const { built, player } = await lockFixture();
  await assert.rejects(verifyLockTx(built.tx, built.messageB64, player.address, built.sponsor), /did not sign/);
});

test('lock: a different lineup memo is refused', async () => {
  const { built, player, sponsorB64 } = await lockFixture();
  const other = await buildLockTx(sponsorB64, player.address, 'dibs:v1:m1:SWAPPED', BLOCKHASH, 1000);
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(other.tx));
  const signed = await partiallySignTransaction([player.keyPair], tx);
  await assert.rejects(verifyLockTx(getBase64EncodedWireTransaction(signed), built.messageB64, player.address, built.sponsor), /does not match/);
});

test('lock: another wallet signing is refused', async () => {
  const { built, tx, player } = await lockFixture();
  const impostor = keypair();
  const forged = new Uint8Array(sign(null, Buffer.from(tx.messageBytes as unknown as Uint8Array), impostor.privateKey));
  const signed = { ...tx, signatures: { ...tx.signatures, [player.address]: forged } };
  await assert.rejects(verifyLockTx(getBase64EncodedWireTransaction(signed as any), built.messageB64, player.address, built.sponsor), /did not sign/);
});
