'use no memo'
// Home-screen widget: your most urgent match as a tiny scoreboard. Rendered to native Android views,
// so only the library's widget primitives work here (no React Native components or hooks).
import { FlexWidget, TextWidget } from 'react-native-android-widget'

export type WidgetMatch = {
  kind: 'turn' | 'lock' | 'waiting' | 'live' | 'result'
  matchId: string
  opponentName: string
  opponentCode: string
  you: number | null
  them: number | null
  outcome: 'win' | 'loss' | 'draw' | null
}

const BG = '#0D0F13'
const CARD = '#161A21'
const TEXT = '#F2F4F7'
const DIM = '#9AA3B2'
const YOU = '#FFB040'
const OPP = '#6FD3FF'
const DISPLAY = 'ArchivoExtraCondensed-BlackItalic'

const signed = (n: number) => (n > 0 ? `+${n.toFixed(1)}` : n < 0 ? `−${Math.abs(n).toFixed(1)}` : '0.0')

function status(m: WidgetMatch | null): { label: string; color: `#${string}`; line: string } {
  if (!m) return { label: 'TODAY’S SLATE', color: YOU, line: 'Draft five long-tail coins. Tap to play.' }
  switch (m.kind) {
    case 'turn':
      return { label: 'ON THE CLOCK', color: YOU, line: `Your pick against ${m.opponentName}.` }
    case 'lock':
      return { label: 'LOCK YOUR LINEUP', color: YOU, line: `The draft with ${m.opponentName} is done.` }
    case 'waiting':
      return { label: `${m.opponentCode} IS UP`, color: OPP, line: `Waiting on ${m.opponentName}.` }
    case 'live':
      return { label: 'LIVE', color: OPP, line: `Live against ${m.opponentName}.` }
    default:
      return {
        label: m.outcome === 'win' ? 'YOU WIN' : m.outcome === 'loss' ? `${m.opponentCode} WINS` : 'DRAW',
        color: m.outcome === 'loss' ? OPP : YOU,
        line: `Full time against ${m.opponentName}.`,
      }
  }
}

export function MatchWidget({ match, signedIn }: { match: WidgetMatch | null; signedIn: boolean }) {
  const s = signedIn ? status(match) : { label: 'DIBS', color: YOU as `#${string}`, line: 'Connect your wallet to start.' }
  const uri = match ? (match.kind === 'result' ? `dibs://match/${match.matchId}` : `dibs://draft/${match.matchId}`) : 'dibs://'
  const scored = match?.kind === 'result' && match.you !== null && match.them !== null
  return (
    <FlexWidget
      clickAction="OPEN_URI"
      clickActionData={{ uri }}
      style={{ height: 'match_parent', width: 'match_parent', backgroundColor: BG, borderRadius: 24, padding: 16, flexDirection: 'column', justifyContent: 'space-between' }}
    >
      <FlexWidget style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', width: 'match_parent' }}>
        <TextWidget text="DIBS" style={{ fontFamily: DISPLAY, fontSize: 22, color: YOU }} />
        <TextWidget text={match ? `VS ${match.opponentCode}` : ''} style={{ fontFamily: DISPLAY, fontSize: 20, color: OPP }} maxLines={1} />
      </FlexWidget>
      {scored ? (
        <FlexWidget style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', width: 'match_parent', backgroundColor: CARD, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 6 }}>
          <FlexWidget style={{ flexDirection: 'column' }}>
            <TextWidget text="YOU" style={{ fontSize: 11, color: YOU, fontWeight: '700' }} />
            <TextWidget text={signed(match!.you!)} style={{ fontFamily: DISPLAY, fontSize: 34, color: YOU }} />
          </FlexWidget>
          <FlexWidget style={{ flexDirection: 'column', alignItems: 'flex-end' }}>
            <TextWidget text={match!.opponentCode} style={{ fontSize: 11, color: OPP, fontWeight: '700' }} />
            <TextWidget text={signed(match!.them!)} style={{ fontFamily: DISPLAY, fontSize: 34, color: OPP }} />
          </FlexWidget>
        </FlexWidget>
      ) : (
        <TextWidget text={s.label} style={{ fontFamily: DISPLAY, fontSize: 36, color: s.color }} maxLines={1} truncate="END" />
      )}
      {scored ? <TextWidget text="Price data by CoinGecko" style={{ fontSize: 10, color: DIM }} /> : null}
      <TextWidget text={scored ? `${match!.outcome === 'win' ? 'You win' : match!.outcome === 'loss' ? `${match!.opponentName} wins` : 'Draw'}. ${s.line}` : s.line} style={{ fontSize: 13, color: scored ? DIM : TEXT }} maxLines={1} truncate="END" />
    </FlexWidget>
  )
}
