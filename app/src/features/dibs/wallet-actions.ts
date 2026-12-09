// The two wallet moments in Dibs: signing in, and locking a lineup onchain.
import {
  createSolanaRpc,
  getBase64Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  type Transaction,
} from '@solana/kit'
import type { Account, SignInOutput, SignInPayload } from '@wallet-ui/react-native-kit'

import { api, setSession, type LockRequest, type Match, type Session } from './api'

// Locks always go to devnet: free, public, and the sponsor pays the fee.
export const DEVNET_RPC = 'https://api.devnet.solana.com'
const devnet = createSolanaRpc(DEVNET_RPC)
const b64 = getBase64Decoder()

/**
 * @wallet-ui turns MWA's base64 strings into the UTF-8 bytes of that base64 text instead of decoding
 * them. Accept either form so a library fix can't break sign-in.
 */
function asBase64(field: Uint8Array): string {
  const text = String.fromCharCode(...field)
  return /^[A-Za-z0-9+/]+={0,2}$/.test(text) && text.length % 4 === 0 ? text : b64.decode(field)
}

export async function signInToDibs(account: Account | undefined, signIn: (p: SignInPayload) => Promise<SignInOutput>): Promise<Session> {
  const { nonce, domain, statement } = await api<{ nonce: string; domain: string; statement: string }>('/auth/nonce', { auth: false })
  const issuedAt = new Date()
  const out = await signIn({
    ...(account ? { address: account.address.toString() } : {}),
    chainId: 'solana:devnet',
    domain,
    statement,
    uri: 'dibs://',
    version: '1',
    nonce,
    issuedAt: issuedAt.toISOString(),
    expirationTime: new Date(issuedAt.getTime() + 5 * 60_000).toISOString(),
  })
  const session = await api<Session>('/auth/verify', {
    auth: false,
    body: {
      address: out.account.address.toString(),
      signedMessage: asBase64(out.signedMessage),
      signature: asBase64(out.signature),
    },
  })
  setSession(session)
  return session
}

/** Turns low-level network failures into a sentence a player can act on. */
export function friendly(e: unknown): string {
  const msg = String((e as any)?.message ?? e)
  if (/declin|reject|cancel/i.test(msg)) return 'You cancelled in your wallet. Nothing was signed.'
  if (/UnknownHost|Network request failed|fetch failed|ENOTFOUND/i.test(msg)) return 'Can’t reach Solana devnet right now. Check your connection and try again.'
  if (/timed? ?out/i.test(msg)) return 'Your wallet didn’t respond in time. Open it and try again.'
  if (/insufficient|no record of a prior credit|debit an account/i.test(msg)) return 'The Dibs fee account is out of devnet SOL. Try again later.'
  return msg
}

const NETWORK_ERROR = /UnknownHost|Network request failed|fetch failed|timeout|ENOTFOUND/i

async function withNetworkRetry<T>(fn: () => Promise<T>, tries = 6): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn()
    } catch (e) {
      if (i >= tries - 1 || !NETWORK_ERROR.test(String((e as any)?.message ?? e))) throw e
      await new Promise((r) => setTimeout(r, 400 * (i + 1)))
    }
  }
}

export type LockStep = 'preparing' | 'signing' | 'sending' | 'confirming' | 'scoring'

export async function lockLineup(
  matchId: string,
  signTransactions: (tx: Transaction) => Promise<Transaction>,
  onStep: (s: LockStep) => void = () => {},
): Promise<Match> {
  onStep('preparing')
  const { value: bh } = await devnet.getLatestBlockhash({ commitment: 'confirmed' }).send()
  const req = await api<LockRequest>(`/matches/${matchId}/lock`, {
    body: { blockhash: bh.blockhash, lastValidBlockHeight: Number(bh.lastValidBlockHeight) },
  })
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(req.transaction)) as Transaction
  onStep('signing')
  const signed = await signTransactions(tx)
  const wire = getBase64EncodedWireTransaction(signed)
  onStep('sending')
  // Android can block an app's network for a moment while the wallet still has the foreground,
  // so the first request after signing may fail to resolve DNS. Retry briefly.
  await withNetworkRetry(() => devnet.sendTransaction(wire, { encoding: 'base64', preflightCommitment: 'confirmed' }).send())
  const signature = getSignatureFromTransaction(signed)
  onStep('confirming')
  for (let i = 0; i < 30; i++) {
    const res = await devnet.getSignatureStatuses([signature]).send().catch(() => null)
    const st = res?.value[0]
    if (st?.err) throw new Error('The lock transaction failed on devnet. Try locking again.')
    if (st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized') break
    await new Promise((r) => setTimeout(r, 500))
  }
  onStep('scoring')
  return api<Match>(`/matches/${matchId}/submit`, { body: { signedTransaction: wire } })
}
