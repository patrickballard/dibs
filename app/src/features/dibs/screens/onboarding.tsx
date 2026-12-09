import { useMobileWallet } from '@wallet-ui/react-native-kit'
import { useState } from 'react'
import { View } from 'react-native'

import { C } from '../theme'
import { Body, Button, Display, ErrorNote, Floodlit, Glow } from '../ui'
import { friendly, signInToDibs } from '../wallet-actions'

const STEPS = [
  { n: '1', title: 'Draft five coins', body: 'Snake draft against a bot manager from today’s long-tail Solana slate. Once a coin is claimed, it’s theirs.' },
  { n: '2', title: 'Lock your lineup', body: 'Your wallet signs a free devnet transaction. Dibs pays the fee, so you never need SOL.' },
  { n: '3', title: 'Watch it play out', body: 'Real CoinGecko minute prices decide the match. Biggest move wins.' },
]

export function Onboarding({ onSignedIn }: { onSignedIn: () => void }) {
  const wallet = useMobileWallet()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function start() {
    setBusy(true)
    setError(null)
    try {
      await signInToDibs(wallet.account, wallet.signIn)
      onSignedIn()
    } catch (e: any) {
      setError(friendly(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Floodlit>
      <View style={{ flex: 1, paddingHorizontal: 24, justifyContent: 'space-between', paddingVertical: 24 }}>
        <View style={{ marginTop: 40, alignItems: 'flex-start' }}>
          <Glow color={C.you} width={260} height={160} />
          <Display size={112} color={C.you}>
            DIBS
          </Display>
          <Body size={20} weight="medium" style={{ marginTop: 4 }}>
            Call dibs on the long tail.
          </Body>
          <Body size={15} color={C.dim} style={{ marginTop: 8, maxWidth: 320 }}>
            Fantasy football for Solana memecoins. No money, no betting: just your picks against the market.
          </Body>
        </View>

        <View style={{ gap: 18 }}>
          {STEPS.map((s) => (
            <View key={s.n} style={{ flexDirection: 'row', gap: 14 }}>
              <Display size={34} color={C.faint} style={{ width: 22 }}>
                {s.n}
              </Display>
              <View style={{ flex: 1, gap: 2 }}>
                <Body size={16} weight="bold">
                  {s.title}
                </Body>
                <Body size={14} color={C.dim}>
                  {s.body}
                </Body>
              </View>
            </View>
          ))}
        </View>

        <View style={{ gap: 12 }}>
          {error ? <ErrorNote message={error} /> : null}
          <Button label="Connect wallet" onPress={start} busy={busy} />
          <Body size={12} color={C.faint} style={{ textAlign: 'center' }}>
            Signing in proves you own the wallet. It doesn’t move any funds.
          </Body>
        </View>
      </View>
    </Floodlit>
  )
}
