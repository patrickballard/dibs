// Client for the Dibs API (Cloudflare Worker). The CoinGecko key lives only on the server.
import { createMMKV } from 'react-native-mmkv'

// In development the emulator reaches the local Worker through `adb reverse tcp:8787 tcp:8787`.
export const API_URL = (process.env.EXPO_PUBLIC_API_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '')

const storage = createMMKV({ id: 'dibs' })
const TOKEN_KEY = 'session'

export type Session = { token: string; address: string }

export function getSession(): Session | null {
  const raw = storage.getString(TOKEN_KEY)
  return raw ? (JSON.parse(raw) as Session) : null
}
export function setSession(s: Session | null) {
  if (s) storage.set(TOKEN_KEY, JSON.stringify(s))
  else storage.remove(TOKEN_KEY)
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (opts.auth !== false) {
    const s = getSession()
    if (s) headers.authorization = `Bearer ${s.token}`
  }
  let res: Response | undefined
  // Android reuses keep-alive connections, and a POST sent on one the server already closed (say, while
  // the wallet was open) fails without reaching the server. Retrying on a fresh connection fixes it.
  for (let attempt = 0; !res; attempt++) {
    try {
      res = await fetch(API_URL + path, {
        method: opts.method ?? (opts.body ? 'POST' : 'GET'),
        headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      })
    } catch {
      if (attempt >= 2) throw new ApiError('Can’t reach Dibs. Check your connection and try again.', 0)
      await new Promise((r) => setTimeout(r, 300 * (attempt + 1)))
    }
  }
  const data = await res.json().catch(() => ({}))
  if (res.status === 401 && opts.auth !== false) setSession(null)
  if (!res.ok) throw new ApiError(data.error ?? data.message ?? `Request failed (${res.status})`, res.status)
  return data as T
}

// ---- shapes returned by the API ----

export type Bot = { id: string; name: string; code: string; style: string; human?: boolean }

/** The link a friend opens to accept a challenge. It works in any messaging app. */
export const inviteUrl = (matchId: string) => `${API_URL}/j/${matchId}`

export type Card = {
  address: string
  symbol: string
  name: string
  pool: string
  dex: string
  poolCreatedAt: string
  liquidityUsd: number
  volume24hUsd: number
  buys24h: number
  sells24h: number
  fdvUsd: number
  image: string | null
  gtScore: number
  gtScoreDetails: Record<string, number>
  holders: number
  top10Pct: number
  developer: string | null
  mintAuthority: 'revoked' | 'live' | 'unknown'
  freezeAuthority: 'revoked' | 'live' | 'unknown'
  sparkline: number[]
  change7dPct: number
}

export type Attribution = { price: { text: string; url: string }; onchain: { text: string; url: string } }

export type Slate = {
  id: string
  windowStart: number
  windowEnd: number
  builtAt: number
  floors: Record<string, number>
  rejected: Record<string, number>
  cards: Card[]
  bots: Bot[]
  attribution: Attribution
}

export type PickResult = { address: string; symbol: string; start: number; end: number; points: number; status: 'ok' | 'stale' | 'out' }

export type Result = {
  you: PickResult[]
  bot: PickResult[]
  youTotal: number
  botTotal: number
  outcome: 'win' | 'loss' | 'draw'
  tiebreak: string | null
  window: { start: number; end: number }
  method: string
  sources?: { symbol: string; pool: string; endpoint: string }[]
  race?: { you: { address: string; path: [number, number][] }[]; bot: { address: string; path: [number, number][] }[] }
}

export type Match = {
  id: string
  mode: 'replay' | 'sprint' | 'live'
  slateId: string
  // waiting: friend hasn't accepted. locked: you locked, your friend hasn't yet.
  status: 'waiting' | 'drafting' | 'lockable' | 'locked' | 'live' | 'settled'
  first: 'you' | 'bot'
  turn: 'you' | 'bot' | null
  opponent: Bot
  friend: boolean
  host: boolean
  opponentLocked: boolean
  youPicks: string[]
  botPicks: string[]
  cards: Card[]
  lock: { signature: string; explorer: string; lineupHash: string; lockedAt: number } | null
  window: { start: number; end: number } | null
  result: Result | null
  live?: { youTotal: number; botTotal: number; leading: string; pricesUpdatedAt: number | null } | null
  attribution: Attribution
}

export type LockRequest = { transaction: string; memo: string; lineupHash: string; network: 'devnet'; feePaidBy: string }
