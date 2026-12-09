import { useQuery } from '@tanstack/react-query'
import { router } from 'expo-router'
import { useState } from 'react'
import { View } from 'react-native'

import { api, getSession, type Match } from '../api'
import { C } from '../theme'
import { Body, Button, Display, ErrorNote, Floodlit } from '../ui'
import { registerForPush } from '../push'
import { Onboarding } from './onboarding'

type Invite = { id: string; host: string; open: boolean; slateId: string }

/** Opened from a friend's invite link (dibs://join/<id>). Signs in first if needed, then takes the open seat. */
export function Join({ id }: { id: string }) {
  const [signedIn, setSignedIn] = useState(() => !!getSession())
  const invite = useQuery({ queryKey: ['invite', id], queryFn: () => api<Invite>(`/invites/${id}`, { auth: false }) })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!signedIn) return <Onboarding onSignedIn={() => setSignedIn(true)} />

  async function accept() {
    setBusy(true)
    setError(null)
    try {
      await registerForPush({ ask: true })
      await api<Match>(`/matches/${id}/join`, { body: {} })
      router.replace(`/draft/${id}`)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const inv = invite.data
  return (
    <Floodlit>
      <View style={{ flex: 1, padding: 24, justifyContent: 'center', gap: 18 }}>
        {invite.error ? (
          <ErrorNote message={(invite.error as Error).message} onRetry={() => invite.refetch()} />
        ) : !inv ? (
          <Body color={C.dim}>Opening the invite…</Body>
        ) : (
          <>
            <Body size={13} weight="bold" color={C.opp}>
              Friend challenge
            </Body>
            <Display size={52}>{inv.open ? `${inv.host} called dibs first` : 'This seat is taken'}</Display>
            <Body size={16} color={C.dim}>
              {inv.open
                ? 'Draft five coins from today’s long-tail Solana slate, taking turns with your friend. Once you both lock, the real prices replay and decide it.'
                : 'Someone already accepted this challenge. If it was you, it’s in your matches.'}
            </Body>
            {error ? <ErrorNote message={error} /> : null}
            {inv.open ? <Button label="Accept challenge" onPress={accept} busy={busy} /> : null}
            <Button label={inv.open ? 'Not now' : 'Go to my matches'} kind="ghost" onPress={() => router.replace('/')} />
          </>
        )}
      </View>
    </Floodlit>
  )
}
