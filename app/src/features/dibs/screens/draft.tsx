import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMobileWallet } from '@wallet-ui/react-native-kit'
import { router } from 'expo-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { FlatList, Linking, Modal, Pressable, ScrollView, Share, View } from 'react-native'

import { api, inviteUrl, type Card, type Match } from '../api'
import { ScoutCard, ScoutRow } from '../scout'
import { C } from '../theme'
import { AttributionLine, Body, Button, Display, ErrorNote, Floodlit, Mono, TokenBadge } from '../ui'
import { friendly, lockLineup, type LockStep } from '../wallet-actions'

const ROUNDS = 5
const LOCK_COPY: Record<LockStep, string> = {
  preparing: 'Preparing your lineup…',
  signing: 'Approve in your wallet',
  sending: 'Sending to Solana devnet…',
  confirming: 'Waiting for confirmation…',
  scoring: 'Scoring the replay…',
}

function Bench({ label, code, color, picks, cards }: { label: string; code: string; color: string; picks: string[]; cards: Card[] }) {
  return (
    <View style={{ flex: 1, gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
        <Display size={22} color={color}>
          {code}
        </Display>
        <Body size={12} color={C.faint} lines={1}>
          {label}
        </Body>
      </View>
      <View style={{ flexDirection: 'row', gap: 4 }}>
        {Array.from({ length: ROUNDS }).map((_, i) => {
          const card = cards.find((c) => c.address === picks[i])
          return card ? (
            <TokenBadge key={i} symbol={card.symbol} size={30} ring={color} />
          ) : (
            <View key={i} style={{ width: 30, height: 30, borderRadius: 15, borderWidth: 1, borderStyle: 'dashed', borderColor: C.line }} />
          )
        })}
      </View>
    </View>
  )
}

export function Draft({ id }: { id: string }) {
  const qc = useQueryClient()
  const wallet = useMobileWallet()
  const match = useQuery({
    queryKey: ['match', id],
    queryFn: () => api<Match>(`/matches/${id}`),
    // In a friend match, keep checking while we wait on the other person.
    refetchInterval: (q) => {
      const d = q.state.data
      if (!d?.friend) return false
      return d.status === 'waiting' || d.status === 'locked' || d.status === 'lockable' || (d.status === 'drafting' && d.turn !== 'you') ? 3000 : false
    },
  })
  const [focus, setFocus] = useState<Card | null>(null)
  const [busy, setBusy] = useState(false)
  const [lockStep, setLockStep] = useState<LockStep | null>(null)
  const [error, setError] = useState<string | null>(null)

  const m = match.data
  const locking = useRef(false)
  // A finished match opened from a link goes straight to its result. After a lock, lock() sends
  // the player to the race instead, so this must not fire then.
  useEffect(() => {
    // A friend match settles when the second lock lands, so whoever is waiting still gets the race.
    if (m?.status === 'settled' && !locking.current) router.replace(m.friend ? `/match/${m.id}?race=1` : `/match/${m.id}`)
  }, [m?.status, m?.id, m?.friend])
  const owner = useMemo(() => {
    const o = new Map<string, 'you' | 'bot'>()
    m?.youPicks.forEach((a) => o.set(a, 'you'))
    m?.botPicks.forEach((a) => o.set(a, 'bot'))
    return o
  }, [m])

  if (!m) {
    return (
      <Floodlit>
        <View style={{ padding: 20 }}>{match.error ? <ErrorNote message={(match.error as Error).message} onRetry={() => match.refetch()} /> : <Body color={C.dim}>Opening the draft room…</Body>}</View>
      </Floodlit>
    )
  }

  if (m.status === 'settled') return null

  const pickNo = m.youPicks.length + m.botPicks.length + 1
  const round = Math.min(ROUNDS, Math.ceil(pickNo / 2))
  const yourTurn = m.status === 'drafting' && m.turn === 'you'
  const sym = (a: string) => m.cards.find((c) => c.address === a)?.symbol ?? '?'
  const lastBot = m.botPicks.at(-1)

  async function pick(card: Card) {
    setBusy(true)
    setError(null)
    try {
      const next = await api<Match>(`/matches/${id}/pick`, { body: { address: card.address } })
      qc.setQueryData(['match', id], next)
      setFocus(null)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function lock() {
    setError(null)
    locking.current = true
    try {
      const settled = await lockLineup(id, (tx) => wallet.signTransactions(tx), setLockStep)
      qc.setQueryData(['match', id], settled)
      qc.invalidateQueries({ queryKey: ['mine'] })
      if (settled.status === 'settled') router.replace(`/match/${id}?race=1`)
      else locking.current = false // now waiting on the friend's lock; polling takes over
    } catch (e: any) {
      locking.current = false
      setError(`${friendly(e)} Your lineup isn’t locked yet.`)
    } finally {
      setLockStep(null)
    }
  }

  const available = [...m.cards].sort((a, b) => Number(owner.has(a.address)) - Number(owner.has(b.address)))

  return (
    <Floodlit>
      <View style={{ paddingHorizontal: 16, paddingTop: 8, gap: 12 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Pressable accessibilityRole="button" onPress={() => router.back()} hitSlop={12}>
            <Body size={14} weight="bold" color={C.dim}>
              Back
            </Body>
          </Pressable>
          <Body size={13} color={C.faint}>
            {m.status === 'drafting' ? `Round ${round} of ${ROUNDS}` : m.status === 'waiting' ? 'Invite open' : 'Draft complete'}
          </Body>
        </View>
        <View style={{ flexDirection: 'row', gap: 12, backgroundColor: C.card, borderRadius: 16, borderWidth: 1, borderColor: C.line, padding: 12 }}>
          <Bench label="You" code="YOU" color={C.you} picks={m.youPicks} cards={m.cards} />
          <Bench label={m.friend ? m.opponent.name : `${m.opponent.name}, bot`} code={m.opponent.code} color={C.opp} picks={m.botPicks} cards={m.cards} />
        </View>
        {m.status === 'drafting' ? (
          <View style={{ paddingVertical: 4 }}>
            <Display size={34} color={yourTurn ? C.you : C.opp}>
              {yourTurn ? 'YOU’RE ON THE CLOCK' : `${m.opponent.code} IS PICKING`}
            </Display>
            <Body size={13} color={C.dim}>
              {lastBot ? `${m.opponent.name} took ${sym(lastBot)}. ` : ''}
              {yourTurn ? 'Tap a coin to scout it, then call dibs.' : m.friend ? 'Scout while you wait. This updates by itself.' : 'Tap a coin to scout it.'}
            </Body>
          </View>
        ) : null}
        {error ? <ErrorNote message={error} /> : null}
      </View>

      {m.status === 'waiting' ? (
        <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
          <Display size={40}>CHALLENGE A FRIEND</Display>
          <Body size={15} color={C.dim}>
            Send this link. When your friend opens it and connects a wallet, you draft from today’s slate in turns. Once you both lock, the same real 24 hours replays for both of you.
          </Body>
          <View style={{ backgroundColor: C.card, borderRadius: 16, borderWidth: 1, borderColor: C.line, padding: 14 }}>
            <Mono>{inviteUrl(m.id)}</Mono>
          </View>
          <Button
            label="Share invite"
            onPress={() => Share.share({ message: `I called dibs first. Draft five Solana memecoins against me and let the real prices decide it: ${inviteUrl(m.id)}` })}
          />
          <Body size={13} color={C.faint}>
            Waiting for your friend to accept. This page updates by itself.
          </Body>
        </ScrollView>
      ) : m.status === 'locked' ? (
        <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
          <Display size={40} color={C.you}>
            LOCKED IN
          </Display>
          <Body size={15} color={C.dim}>
            Your lineup is sealed on Solana devnet. Waiting for {m.opponent.name} to lock theirs. The match plays the moment they do.
          </Body>
          {m.lock ? (
            <Pressable accessibilityRole="link" onPress={() => Linking.openURL(m.lock!.explorer)}>
              <Body size={14} weight="bold" color={C.you}>
                View your lock on Solana Explorer
              </Body>
            </Pressable>
          ) : null}
        </ScrollView>
      ) : m.status === 'drafting' ? (
        <FlatList
          data={available}
          keyExtractor={(c) => c.address}
          contentContainerStyle={{ padding: 16, gap: 8, paddingBottom: 40 }}
          renderItem={({ item }) => <ScoutRow card={item} owner={owner.get(item.address)} onPress={owner.has(item.address) ? undefined : () => setFocus(item)} />}
          ListFooterComponent={<AttributionLine attribution={m.attribution} style={{ marginTop: 12 }} />}
        />
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
          <Display size={40}>LOCK YOUR LINEUP</Display>
          <Body size={15} color={C.dim}>
            Your wallet signs a devnet transaction that records a fingerprint of both lineups. Dibs pays the network fee, and nothing can change your picks after this.
            {m.friend ? (m.opponentLocked ? ` ${m.opponent.name} has already locked.` : ` ${m.opponent.name} locks separately.`) : ''}
          </Body>
          <View style={{ backgroundColor: C.card, borderRadius: 16, borderWidth: 1, borderColor: C.line, padding: 14, gap: 10 }}>
            <Body size={13} color={C.faint}>
              Your five
            </Body>
            <Body size={20} weight="bold" color={C.you}>
              {m.youPicks.map(sym).join(', ')}
            </Body>
            <Body size={13} color={C.faint}>
              {m.opponent.name}
            </Body>
            <Body size={20} weight="bold" color={C.opp}>
              {m.botPicks.map(sym).join(', ')}
            </Body>
          </View>
          <Button label={lockStep ? LOCK_COPY[lockStep] : 'Lock lineup'} onPress={lock} busy={lockStep !== null && lockStep !== 'signing'} disabled={lockStep !== null} />
          <Pressable accessibilityRole="link" onPress={() => Linking.openURL('https://explorer.solana.com/?cluster=devnet')}>
            <Mono>Network: Solana devnet. Fee paid by Dibs.</Mono>
          </Pressable>
        </ScrollView>
      )}

      <Modal visible={!!focus} transparent animationType="slide" onRequestClose={() => setFocus(null)}>
        <Pressable accessibilityLabel="Close" onPress={() => setFocus(null)} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)' }} />
        <View style={{ backgroundColor: C.bg, padding: 16, paddingBottom: 32, borderTopLeftRadius: 24, borderTopRightRadius: 24, borderTopWidth: 1, borderColor: C.line }}>
          {focus ? <ScoutCard card={focus} canPick={yourTurn} busy={busy} onDibs={() => pick(focus)} /> : null}
        </View>
      </Modal>
    </Floodlit>
  )
}
