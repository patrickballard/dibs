// Sign In With Solana (SIWS) verification and stateless session tokens.
// The wallet signs a human-readable message containing a nonce we issued; we check the nonce,
// the domain, the expiry and the ed25519 signature against the wallet address.

import { getAddressEncoder, address as toAddress } from '@solana/kit';

/** The live API's host: the app's wallet identity and every sign-in message use it, so wallets can verify Dibs. */
export const SIWS_DOMAIN = 'dibs-api.widgetworks.workers.dev';
export const SESSION_TTL_SECONDS = 30 * 24 * 3600;
export const NONCE_TTL_SECONDS = 10 * 60;

const b64 = {
  decode: (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)),
  url: (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
};

export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20);
}

export interface ParsedSiws {
  domain: string;
  address: string;
  nonce: string | null;
  expirationTime: string | null;
}

/** Parses the standard SIWS message text. */
export function parseSiwsMessage(text: string): ParsedSiws {
  const lines = text.split('\n');
  const m = /^(.+) wants you to sign in with your Solana account:$/.exec(lines[0] ?? '');
  const field = (name: string) => {
    const line = lines.find((l) => l.startsWith(`${name}: `));
    return line ? line.slice(name.length + 2).trim() : null;
  };
  return { domain: m?.[1] ?? '', address: (lines[1] ?? '').trim(), nonce: field('Nonce'), expirationTime: field('Expiration Time') };
}

export async function verifyEd25519(addr: string, message: Uint8Array, signature: Uint8Array): Promise<boolean> {
  const pub = getAddressEncoder().encode(toAddress(addr)) as Uint8Array;
  const key = await crypto.subtle.importKey('raw', pub, { name: 'Ed25519' }, false, ['verify']);
  return crypto.subtle.verify({ name: 'Ed25519' }, key, signature, message);
}

export async function verifySiws(
  input: { address: string; signedMessage: string; signature: string },
  checkNonce: (nonce: string) => Promise<boolean>,
  now = Date.now(),
): Promise<{ ok: true; address: string } | { ok: false; error: string }> {
  const message = b64.decode(input.signedMessage);
  const signature = b64.decode(input.signature);
  const parsed = parseSiwsMessage(new TextDecoder().decode(message));
  if (parsed.domain !== SIWS_DOMAIN) return { ok: false, error: 'Sign-in message is for a different app.' };
  if (parsed.address !== input.address) return { ok: false, error: 'Sign-in message is for a different wallet.' };
  if (parsed.expirationTime && Date.parse(parsed.expirationTime) < now) return { ok: false, error: 'Sign-in request expired. Try again.' };
  if (!parsed.nonce || !(await checkNonce(parsed.nonce))) return { ok: false, error: 'Sign-in request is no longer valid. Try again.' };
  if (!(await verifyEd25519(input.address, message, signature))) return { ok: false, error: 'Signature does not match the wallet.' };
  return { ok: true, address: input.address };
}

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64.url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data))));
}

export async function issueSession(secret: string, addr: string, now = Date.now()): Promise<string> {
  const exp = Math.floor(now / 1000) + SESSION_TTL_SECONDS;
  return `${addr}.${exp}.${await hmac(secret, `${addr}.${exp}`)}`;
}

export async function readSession(secret: string, token: string | undefined, now = Date.now()): Promise<string | null> {
  if (!token) return null;
  const [addr, exp, sig] = token.split('.');
  if (!addr || !exp || !sig) return null;
  if (Number(exp) < now / 1000) return null;
  return (await hmac(secret, `${addr}.${exp}`)) === sig ? addr : null;
}
