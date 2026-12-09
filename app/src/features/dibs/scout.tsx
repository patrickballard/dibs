// Scouting: everything you know about a token before you call dibs.
import { Linking, Pressable, Text, View } from 'react-native'

import type { Card } from './api'
import { C, F, short, signed, usd } from './theme'
import { Body, Button, Display, Mono, Sparkline, TokenBadge } from './ui'

export type Flag = { label: string; level: 'watch' | 'risk'; why: string }

/** The injury report: plain-language reasons a pick could go wrong. */
export function flagsFor(c: Card): Flag[] {
  const f: Flag[] = []
  if (c.mintAuthority === 'live') f.push({ label: 'Mint live', level: 'risk', why: 'The creator can still mint new supply.' })
  if (c.freezeAuthority === 'live') f.push({ label: 'Freeze live', level: 'risk', why: 'The creator can still freeze holders’ tokens.' })
  if (c.top10Pct > 40) f.push({ label: 'Whale heavy', level: 'watch', why: `The top 10 wallets hold ${c.top10Pct.toFixed(0)}% of supply.` })
  if (c.liquidityUsd < 200_000) f.push({ label: 'Thin pool', level: 'watch', why: `Only ${usd(c.liquidityUsd)} of liquidity: small trades move the price.` })
  const ageDays = (Date.now() - Date.parse(c.poolCreatedAt)) / 86_400_000
  if (ageDays < 7) f.push({ label: 'Rookie', level: 'watch', why: `The pool is ${Math.max(1, Math.round(ageDays))} days old.` })
  return f
}

function FlagChip({ flag }: { flag: Flag }) {
  const color = flag.level === 'risk' ? C.down : C.warn
  return (
    <View style={{ borderWidth: 1, borderColor: color, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1 }}>
      <Text style={{ fontFamily: F.uiBold, fontSize: 11, color }}>{flag.label}</Text>
    </View>
  )
}

export function ScoutRow({ card, owner, onPress, selected }: { card: Card; owner?: 'you' | 'bot'; onPress?: () => void; selected?: boolean }) {
  const flags = flagsFor(card)
  const ownerColor = owner === 'you' ? C.you : owner === 'bot' ? C.opp : undefined
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole="button"
      accessibilityLabel={`${card.symbol}, 7 day change ${signed(card.change7dPct)} percent${owner ? owner === 'you' ? ', your pick' : ', taken by opponent' : ''}`}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 12,
        paddingHorizontal: 14,
        borderRadius: 14,
        backgroundColor: selected ? C.cardHi : C.card,
        borderWidth: 1,
        borderColor: selected ? C.you : ownerColor ?? C.line,
        opacity: owner ? 0.55 : pressed ? 0.85 : 1,
      })}
    >
      <TokenBadge symbol={card.symbol} ring={ownerColor} />
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
          <Display size={24} color={ownerColor ?? C.text}>
            {card.symbol}
          </Display>
          <Body size={12} color={C.faint} lines={1} style={{ flexShrink: 1 }}>
            {card.name}
          </Body>
        </View>
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <Body size={12} color={C.dim}>
            Liq {usd(card.liquidityUsd)}
          </Body>
          <Body size={12} color={C.dim}>
            GT {card.gtScore}
          </Body>
          {flags.slice(0, 2).map((f) => (
            <FlagChip key={f.label} flag={f} />
          ))}
        </View>
      </View>
      <View style={{ alignItems: 'flex-end', gap: 2 }}>
        <Sparkline data={card.sparkline} width={72} height={24} />
        <Body size={12} weight="bold" color={card.change7dPct >= 0 ? C.up : C.down}>
          {signed(card.change7dPct)}% 7d
        </Body>
      </View>
    </Pressable>
  )
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <View style={{ flexBasis: '47%', flexGrow: 1, backgroundColor: C.bg, borderRadius: 10, padding: 10, gap: 2 }}>
      <Body size={12} color={C.faint}>
        {label}
      </Body>
      <Body size={16} weight="bold">
        {value}
      </Body>
      {hint ? (
        <Body size={11} color={C.faint}>
          {hint}
        </Body>
      ) : null}
    </View>
  )
}

/** Full scouting card. Every number links back to its GeckoTerminal source. */
export function ScoutCard({ card, onDibs, canPick, busy }: { card: Card; onDibs?: () => void; canPick?: boolean; busy?: boolean }) {
  const flags = flagsFor(card)
  const buyShare = card.buys24h + card.sells24h > 0 ? Math.round((card.buys24h / (card.buys24h + card.sells24h)) * 100) : 50
  const ageDays = Math.round((Date.now() - Date.parse(card.poolCreatedAt)) / 86_400_000)
  return (
    <View style={{ backgroundColor: C.card, borderRadius: 18, borderWidth: 1, borderColor: C.line, padding: 16, gap: 14 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <TokenBadge symbol={card.symbol} size={48} />
        <View style={{ flex: 1 }}>
          <Display size={36}>{card.symbol}</Display>
          <Body size={13} color={C.dim} lines={1}>
            {card.name}
          </Body>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <Display size={28} color={card.change7dPct >= 0 ? C.up : C.down}>
            {signed(card.change7dPct)}%
          </Display>
          <Body size={11} color={C.faint}>
            last 7 days
          </Body>
        </View>
      </View>
      <Sparkline data={card.sparkline} width={320} height={56} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Stat label="GeckoTerminal score" value={`${card.gtScore} / 100`} hint={`Holders ${Math.round(card.gtScoreDetails.holders ?? 0)}, trades ${Math.round(card.gtScoreDetails.transaction ?? 0)}`} />
        <Stat label="Liquidity" value={usd(card.liquidityUsd)} hint={card.dex.replace(/[-_]/g, ' ')} />
        <Stat label="24h volume" value={usd(card.volume24hUsd)} hint={`${buyShare}% of trades were buys`} />
        <Stat label="Holders" value={card.holders.toLocaleString('en-US')} hint={`Top 10 hold ${card.top10Pct.toFixed(0)}%`} />
        <Stat label="Pool age" value={`${ageDays} days`} />
        <Stat label="Value (FDV)" value={usd(card.fdvUsd)} />
      </View>
      {flags.length ? (
        <View style={{ gap: 6 }}>
          <Body size={13} weight="bold">
            Injury report
          </Body>
          {flags.map((f) => (
            <View key={f.label} style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
              <FlagChip flag={f} />
              <Body size={13} color={C.dim} style={{ flex: 1 }}>
                {f.why}
              </Body>
            </View>
          ))}
        </View>
      ) : (
        <Body size={13} color={C.up}>
          Clean bill of health: no scouting flags.
        </Body>
      )}
      <Pressable accessibilityRole="link" onPress={() => Linking.openURL(`https://www.geckoterminal.com/solana/pools/${card.pool}`)}>
        <Mono>Pool {short(card.pool)} on GeckoTerminal</Mono>
      </Pressable>
      {onDibs ? <Button label={canPick ? `Call dibs on ${card.symbol}` : 'Wait for your pick'} onPress={onDibs} disabled={!canPick} busy={busy} /> : null}
    </View>
  )
}
