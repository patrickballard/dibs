// Lineup lock: a Memo Program transaction on devnet, signed by the player's wallet,
// with our sponsor account paying the fee so players never need SOL.
// Memo format: dibs:v1:<matchId>:<sha256 of lineup>
//
// Solana's public RPC refuses requests from Cloudflare Workers, so the Worker never talks to an RPC:
// the app fetches a recent blockhash and sends the final transaction; the Worker builds the exact
// transaction, adds the sponsor signature, and verifies both signatures offline before accepting it.

import {
  address,
  appendTransactionMessageInstruction,
  compileTransaction,
  createKeyPairSignerFromBytes,
  createNoopSigner,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
} from '@solana/kit';
import { getAddMemoInstruction } from '@solana-program/memo';
import { verifyEd25519 } from './auth.ts';

export function memoText(matchId: string, hash: string) {
  return `dibs:v1:${matchId}:${hash}`;
}

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function sponsorSigner(secretB64: string) {
  return createKeyPairSignerFromBytes(fromB64(secretB64));
}

/** Builds the lock transaction on the app's blockhash and adds the sponsor's fee-payer signature. */
export async function buildLockTx(sponsorSecretB64: string, player: string, memo: string, blockhash: string, lastValidBlockHeight: number) {
  const sponsor = await sponsorSigner(sponsorSecretB64);
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(sponsor, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash as Blockhash, lastValidBlockHeight: BigInt(lastValidBlockHeight) }, m),
    (m) => appendTransactionMessageInstruction(getAddMemoInstruction({ memo, signers: [createNoopSigner(address(player))] }), m),
  );
  const signed = await partiallySignTransaction([sponsor.keyPair], compileTransaction(message));
  return {
    tx: getBase64EncodedWireTransaction(signed) as string,
    messageB64: toB64(new Uint8Array(signed.messageBytes)),
    sponsor: sponsor.address as string,
  };
}

/**
 * Checks the wallet-signed transaction is byte-for-byte the one we issued and that the player and
 * sponsor signatures are both valid. Returns the transaction signature (its id on the explorer).
 */
export async function verifyLockTx(signedB64: string, expectedMessageB64: string, player: string, sponsor: string): Promise<string> {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(signedB64));
  const message = new Uint8Array(tx.messageBytes);
  if (toB64(message) !== expectedMessageB64) throw new Error('Signed transaction does not match the lineup we issued.');
  const playerSig = tx.signatures[address(player)];
  const sponsorSig = tx.signatures[address(sponsor)];
  if (!playerSig || !(await verifyEd25519(player, message, new Uint8Array(playerSig)))) throw new Error('The wallet did not sign the lineup.');
  if (!sponsorSig || !(await verifyEd25519(sponsor, message, new Uint8Array(sponsorSig)))) throw new Error('The fee signature is missing.');
  return getSignatureFromTransaction(tx) as string;
}

export function explorerUrl(signature: string) {
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}
