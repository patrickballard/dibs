import { useQuery } from '@tanstack/react-query'
import { router } from 'expo-router'
import { useState } from 'react'
import { Pressable, RefreshControl, ScrollView, View } from 'react-native'

import { api, getSession, type Match, type Slate } from '../api'
import { C, short, signed } from '../theme'
import { AttributionLine, Body, Button, Display, ErrorNote, Floodlit } from '../ui'

type MyMatch = { id: string; mode: string; slate_id: string; opponent: string; status: string; you_score: number | null; outcome: string | null; created_at: number }

function windowLabel(start: number, end: number) {
  const f = (t: number) => new Date(t * 1000).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })
  return `${f(start)} to ${f(end)} UTC`
}

export function Home() {
  const session = getSession()
  const slate = useQuery({ queryKey: ['slate'], queryFn: () => api<Slate>('/slate/today', { auth: false }) })
  const mine = useQuery({ queryKey: ['mine'], queryFn: () => api<{ matches: MyMatch[] }>('/me/matches') })
  const [opponent, setOpponent] = useState('mo')
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function play() {
    setStarting(true)
    setError(null)
    try {
      const m = await api<Match>('/matches', { body: { mode: 'replay', opponent } })
      router.push(`/draft/${m.id}`)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setStarting(false)
    }
  }

  const s = slate.data
  return (
    <Floodlit>
      <ScrollView
        contentContainerStyle={{ padding: 20, gap: 22, paddingBottom: 40 }}
        refreshControl={<RefreshControl refreshing={slate.isRefetching} onRefresh={() => { slate.refetch(); mine.refetch() }} tintColor={C.you} />}
      >
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Display size={40} color={C.you}>
            DIBS
          </Display>
          <Pressable accessibilityRole="button" onPress={() => router.push('/leaderboard')} hitSlop={12}>
            <Body size={14} weight="bold" color={C.dim}>
              Leaderboard
            </Body>
          </Pressable>
        </View>

        <View style={{ backgroundColor: C.card, borderRadius: 20, borderWidth: 1, borderColor: C.line, padding: 18, gap: 14 }}>
          <Body size={13} weight="bold" color={C.you}>
            Daily Dibs Replay
          </Body>
          <Display size={44}>TODAY’S SLATE</Display>
          {s ? (
            <Body size={14} color={C.dim}>
              {s.cards.length} long-tail coins. You draft blind, then the match replays the real 24 hours from {windowLabel(s.windowStart, s.windowEnd)}.
            </Body>
          ) : slate.error ? (
            <ErrorNote message={(slate.error as Error).message} onRetry={() => slate.refetch()} />
          ) : (
            <Body size={14} color={C.dim}>
              Scouting today’s slate…
            </Body>
          )}
          {s ? (
            <View style={{ gap: 8 }}>
              <Body size={13} color={C.faint}>
                Pick your opponent
              </Body>
              {s.bots.map((b) => (
                <Pressable
                  key={b.id}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: opponent === b.id }}
                  onPress={() => setOpponent(b.id)}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: opponent === b.id ? C.opp : C.line, backgroundColor: opponent === b.id ? 'rgba(111,211,255,0.06)' : 'transparent' }}
                >
                  <Display size={22} color={C.opp} style={{ width: 44 }}>
                    {b.code}
                  </Display>
                  <View style={{ flex: 1 }}>
                    <Body size={15} weight="bold">
                      {b.name} <Body size={12} color={C.faint}>bot</Body>
                    </Body>
                    <Body size={13} color={C.dim}>
                      {b.style}
                    </Body>
                  </View>
                </Pressable>
              ))}
            </View>
          ) : null}
          {error ? <ErrorNote message={error} /> : null}
          <Button label="Start draft" onPress={play} busy={starting} disabled={!s} />
          {s ? <AttributionLine attribution={s.attribution} /> : null}
        </View>

        <View style={{ gap: 10 }}>
          <Body size={16} weight="bold">
            Your matches
          </Body>
          {mine.data?.matches.length ? (
            mine.data.matches.map((m) => (
              <Pressable
                key={m.id}
                accessibilityRole="button"
                onPress={() => router.push(m.status === 'settled' ? `/match/${m.id}` : `/draft/${m.id}`)}
                style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 14, borderRadius: 14, backgroundColor: C.card, borderWidth: 1, borderColor: C.line }}
              >
                <View>
                  <Body size={15} weight="bold">
                    vs {m.opponent === 'mo' ? 'Momentum Mo' : m.opponent === 'wendy' ? 'Whale Wendy' : 'Dart Dan'}
                  </Body>
                  <Body size={12} color={C.faint}>
                    Slate {m.slate_id}
                  </Body>
                </View>
                {m.status === 'settled' ? (
                  <View style={{ alignItems: 'flex-end' }}>
                    <Display size={26} color={m.outcome === 'win' ? C.up : m.outcome === 'loss' ? C.down : C.dim}>
                      {m.outcome === 'win' ? 'W' : m.outcome === 'loss' ? 'L' : 'D'} {signed(m.you_score ?? 0)}
                    </Display>
                  </View>
                ) : (
                  <Body size={13} weight="bold" color={C.you}>
                    {m.status === 'drafting' ? 'Finish draft' : m.status === 'lockable' ? 'Lock lineup' : 'Live'}
                  </Body>
                )}
              </Pressable>
            ))
          ) : (
            <Body size={14} color={C.dim}>
              No matches yet. Start a draft above: it takes about three minutes.
            </Body>
          )}
        </View>
        {session ? (
          <Body size={12} color={C.faint}>
            Signed in as {short(session.address)}
          </Body>
        ) : null}
      </ScrollView>
    </Floodlit>
  )
}
