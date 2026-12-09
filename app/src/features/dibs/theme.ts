// "Night Game": a stadium under floodlights. You are amber, the opponent is ice blue.
export const C = {
  bg: '#0D0F13',
  bgDeep: '#08090C',
  card: '#161A21',
  cardHi: '#1B2029',
  line: '#262C37',
  text: '#F2F4F7',
  dim: '#9AA3B2',
  faint: '#5E6676',
  you: '#FFB040',
  youGlow: 'rgba(255,176,64,0.28)',
  opp: '#6FD3FF',
  oppGlow: 'rgba(111,211,255,0.24)',
  up: '#5BE3B0',
  down: '#FF7A6B',
  warn: '#FFD166',
  flood: 'rgba(214,228,255,0.10)', // floodlight wash
} as const

export const F = {
  // Scores, symbols, big moments
  display: 'ArchivoExtraCondensed-BlackItalic',
  // Everything you read
  ui: 'Archivo_400Regular',
  uiMedium: 'Archivo_500Medium',
  uiBold: 'Archivo_700Bold',
  // Addresses, hashes, signatures
  mono: 'AtkinsonHyperlegibleMono_400Regular',
  monoBold: 'AtkinsonHyperlegibleMono_700Bold',
} as const

export const fontAssets = {
  'ArchivoExtraCondensed-BlackItalic': require('../../../assets/fonts/ArchivoExtraCondensed-BlackItalic.ttf'),
}

export function signed(n: number, digits = 1) {
  const s = Math.abs(n).toFixed(digits)
  return n > 0 ? `+${s}` : n < 0 ? `−${s}` : s
}

export function usd(n: number) {
  if (n >= 999_500_000) return `$${(n / 1e9).toFixed(1)}B`
  if (n >= 999_500) return `$${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `$${Math.round(n / 1e3)}K`
  return `$${Math.round(n)}`
}

export function short(addr: string) {
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`
}
