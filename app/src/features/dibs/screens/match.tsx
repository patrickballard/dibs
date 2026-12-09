import { useQuery } from '@tanstack/react-query'
import { router } from 'expo-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Linking, Pressable, ScrollView, Share, View } from 'react-native'

import { api, API_URL, type Match, type PickResult } from '../api'
import { C, short, signed } from '../theme'
import { AttributionLine, Body, Button, Display, ErrorNote, Floodlit, Glow, Mono, RollingScore } from '../ui'

const RACE_MS = 45_000

type Path = [number, number][]

/** Points for one token at replay time `ts`: the last path sample at or before it. */
function at(path: Path, ts: number) {
  let v = 0
  for (const [t, p] of path) {
    if (t > ts) break
    v = p
  }
  return v
}

function useRace(m: Match | undefined, enabled: boolean) {
  const [progress, setProgress] = useState(enabled ? 0 : 1)
  const started = useRef<number | null>(null)
  useEffect(() => {
    if (!enabled || !m?.result?.race) return
    started.current = Date.now()
    const id = setInterval(() => {
      const p = Math.min(1, (Date.now() - started.current!) / RACE_MS)
      setProgress(p)
      if (p >= 1) clearInterval(id)
    }, 80)
    return () => clearInterval(id)
  }, [enabled, m?.result?.race])
  return { progress, skip: () => setProgress(1) }
}

export function MatchScreen({ id, race }: { id: string; race: boolean }) {
  const match = useQuery({ queryKey: ['match', id], queryFn: () => api<Match>(`/matches/${id}`) })
  const m = match.data
  const { progress, skip } = useRace(m, race)
  const done = progress >= 1

  const live = useMemo(() => {
    const r = m?.result
    if (!r?.race) return null
    const ts = r.window.start + (r.window.end - r.window.start) * progress
    const score = (side: { address: string; path: Path }[]) => side.map((s) => ({ address: s.address, pts: at(s.path, ts) }))
    const you = score(r.race.you)
    const bot = score(r.race.bot)
    return { ts, you, bot, youTotal: you.reduce((a, b) => a + b.pts, 0), botTotal: bot.reduce((a, b) => a + b.pts, 0) }
  }, [m, progress])

  if (!m?.result) {
    return (
      <Floodlit>
        <View style={{ padding: 20 }}>{match.error ? <ErrorNote message={(match.error as Error).message} onRetry={() => match.refetch()} /> : <Body color={C.dim}>Loading the match…</Body>}</View>
      </Floodlit>
    )
  }

  const r = m.result
  const youTotal = done || !live ? r.youTotal : live.youTotal
  const botTotal = done || !live ? r.botTotal : live.botTotal
  const leader = youTotal > botTotal ? 'you' : youTotal < botTotal ? 'bot' : null
  const clock = live ? new Date(live.ts * 1000).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) : ''
  const headline = r.outcome === 'win' ? 'YOU WIN' : r.outcome === 'loss' ? `${m.opponent.code} WINS` : 'DRAW'

  function row(p: PickResult, side: 'you' | 'bot') {
    const pts = done || !live ? p.points : ((side === 'you' ? live.you : live.bot).find((x) => x.address === p.address)?.pts ?? 0)
    const color = side === 'you' ? C.you : C.opp
    const width = Math.min(100, (Math.abs(pts) / 70) * 100)
    return (
      <View key={p.address} style={{ gap: 4 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <Display size={22} color={color}>
            {p.symbol}
          </Display>
          <Body size={15} weight="bold" color={pts >= 0 ? C.up : C.down} style={{ fontVariant: ['tabular-nums'] }}>
            {signed(pts)}
          </Body>
        </View>
        <View style={{ height: 6, backgroundColor: C.bgDeep, borderRadius: 3, flexDirection: 'row', justifyContent: pts >= 0 ? 'flex-start' : 'flex-end' }}>
          <View style={{ width: `${width}%`, backgroundColor: pts >= 0 ? C.up : C.down, borderRadius: 3 }} />
        </View>
        {done && p.status !== 'ok' ? (
          <Body size={12} color={C.warn}>
            {p.status === 'out' ? 'Out: the pool stopped trading, scored at the floor.' : 'Stale: few trades near the end, scored from its last price.'}
          </Body>
        ) : null}
      </View>
    )
  }

  return (
    <Floodlit>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 18, paddingBottom: 48 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <Pressable accessibilityRole="button" onPress={() => router.replace('/')} hitSlop={12}>
            <Body size={14} weight="bold" color={C.dim}>
              Home
            </Body>
          </Pressable>
          {!done ? (
            <Pressable accessibilityRole="button" onPress={skip} hitSlop={12}>
              <Body size={14} weight="bold" color={C.dim}>
                Skip to result
              </Body>
            </Pressable>
          ) : null}
        </View>

        <View style={{ backgroundColor: C.card, borderRadius: 22, borderWidth: 1, borderColor: C.line, paddingVertical: 20, paddingHorizontal: 16, overflow: 'hidden' }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' }}>
            <View style={{ alignItems: 'flex-start', justifyContent: 'center' }}>
              {leader === 'you' ? <Glow color={C.you} width={180} height={110} /> : null}
              <Body size={13} weight="bold" color={C.you}>
                YOU
              </Body>
              <RollingScore value={youTotal} color={C.you} size={64} duration={done ? 600 : 120} />
            </View>
            <View style={{ alignItems: 'flex-end', justifyContent: 'center' }}>
              {leader === 'bot' ? <Glow color={C.opp} width={180} height={110} /> : null}
              <Body size={13} weight="bold" color={C.opp}>
                {m.opponent.code}
              </Body>
              <RollingScore value={botTotal} color={C.opp} size={64} duration={done ? 600 : 120} />
            </View>
          </View>
          <View style={{ height: 4, backgroundColor: C.bgDeep, borderRadius: 2, marginTop: 16 }}>
            <View style={{ width: `${progress * 100}%`, height: 4, backgroundColor: C.text, borderRadius: 2 }} />
          </View>
          <Body size={12} color={C.faint} style={{ marginTop: 6 }}>
            {done ? 'Full time' : `Replaying ${clock} UTC`}
          </Body>
        </View>

        {done ? (
          <View style={{ alignItems: 'center', gap: 4 }}>
            <Display size={64} color={r.outcome === 'win' ? C.you : r.outcome === 'loss' ? C.opp : C.text}>
              {headline}
            </Display>
            {r.tiebreak ? (
              <Body size={13} color={C.dim}>
                Level on points, decided by {r.tiebreak}.
              </Body>
            ) : null}
          </View>
        ) : null}

        <View style={{ flexDirection: 'row', gap: 16 }}>
          <View style={{ flex: 1, gap: 12 }}>{r.you.map((p) => row(p, 'you'))}</View>
          <View style={{ flex: 1, gap: 12 }}>{r.bot.map((p) => row(p, 'bot'))}</View>
        </View>

        {done ? (
          <>
            <View style={{ gap: 10 }}>
              <Button label="Play again" onPress={() => router.replace('/')} />
              <Button
                kind="ghost"
                label="Share result"
                onPress={() =>
                  Share.share({
                    message: `${headline} ${signed(r.youTotal)} to ${signed(r.botTotal)} on Dibs. My five: ${r.you.map((p) => p.symbol).join(', ')}. Think you can pick better? ${API_URL}/r/${m.id}${m.friend && !m.host ? '?s=g' : ''}`,
                  })
                }
              />
            </View>

            <View style={{ backgroundColor: C.card, borderRadius: 16, borderWidth: 1, borderColor: C.line, padding: 14, gap: 10 }}>
              <Body size={15} weight="bold">
                Receipt
              </Body>
              <Body size={13} color={C.dim}>
                {r.method}
              </Body>
              {[...r.you, ...r.bot].map((p) => (
                <View key={p.address} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Mono color={C.text}>{p.symbol}</Mono>
                  <Mono>
                    {p.start.toPrecision(4)} → {p.end.toPrecision(4)} = {signed(p.points)}
                  </Mono>
                </View>
              ))}
              {m.lock ? (
                <Pressable accessibilityRole="link" onPress={() => Linking.openURL(m.lock!.explorer)} style={{ gap: 2 }}>
                  <Body size={13} weight="bold" color={C.you}>
                    View lock on Solana Explorer
                  </Body>
                  <Mono>tx {short(m.lock.signature)}</Mono>
                  <Mono>lineup sha256 {m.lock.lineupHash.slice(0, 16)}…</Mono>
                </Pressable>
              ) : null}
              <AttributionLine attribution={m.attribution} />
            </View>
          </>
        ) : null}
      </ScrollView>
    </Floodlit>
  )
}
