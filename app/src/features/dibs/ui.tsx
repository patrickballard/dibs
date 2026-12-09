// Night Game building blocks.
import { useEffect, useState, type ReactNode } from 'react'
import { ActivityIndicator, Linking, Pressable, Text, View, type TextStyle, type ViewStyle } from 'react-native'
import Svg, { Defs, Ellipse, Path, RadialGradient, Rect, Stop } from 'react-native-svg'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import type { Attribution } from './api'
import { C, F } from './theme'

/** Dark field with two floodlight washes from the top corners. */
export function Floodlit({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const insets = useSafeAreaInsets()
  return (
    <View style={[{ flex: 1, backgroundColor: C.bg }, style]}>
      <Svg style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 420 }} width="100%" height={420} pointerEvents="none">
        <Defs>
          <RadialGradient id="l" cx="8%" cy="0%" rx="70%" ry="80%">
            <Stop offset="0" stopColor="#D6E4FF" stopOpacity={0.16} />
            <Stop offset="1" stopColor="#D6E4FF" stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id="r" cx="92%" cy="0%" rx="70%" ry="80%">
            <Stop offset="0" stopColor="#D6E4FF" stopOpacity={0.12} />
            <Stop offset="1" stopColor="#D6E4FF" stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="420" fill="url(#l)" />
        <Rect x="0" y="0" width="100%" height="420" fill="url(#r)" />
      </Svg>
      <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>{children}</View>
    </View>
  )
}

export function Display({ children, size = 40, color = C.text, style }: { children: ReactNode; size?: number; color?: string; style?: TextStyle }) {
  return (
    <Text style={[{ fontFamily: F.display, fontSize: size, lineHeight: size * 1.02, color, letterSpacing: 0.2 }, style]} numberOfLines={1}>
      {children}
    </Text>
  )
}

export function Body({ children, size = 15, color = C.text, weight = 'regular', style, lines }: { children: ReactNode; size?: number; color?: string; weight?: 'regular' | 'medium' | 'bold'; style?: TextStyle; lines?: number }) {
  const fontFamily = weight === 'bold' ? F.uiBold : weight === 'medium' ? F.uiMedium : F.ui
  return (
    <Text style={[{ fontFamily, fontSize: size, lineHeight: size * 1.4, color }, style]} numberOfLines={lines}>
      {children}
    </Text>
  )
}

export function Mono({ children, size = 12, color = C.dim, style }: { children: ReactNode; size?: number; color?: string; style?: TextStyle }) {
  return <Text style={[{ fontFamily: F.mono, fontSize: size, lineHeight: size * 1.5, color }, style]}>{children}</Text>
}

export function Button({
  label,
  onPress,
  kind = 'primary',
  busy,
  disabled,
  style,
}: {
  label: string
  onPress: () => void
  kind?: 'primary' | 'ghost'
  busy?: boolean
  disabled?: boolean
  style?: ViewStyle
}) {
  const off = disabled || busy
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      onPress={off ? undefined : onPress}
      style={({ pressed }) => [
        {
          minHeight: 56,
          borderRadius: 14,
          alignItems: 'center',
          justifyContent: 'center',
          paddingHorizontal: 20,
          backgroundColor: kind === 'primary' ? C.you : 'transparent',
          borderWidth: kind === 'ghost' ? 1 : 0,
          borderColor: C.line,
          opacity: off ? 0.5 : pressed ? 0.85 : 1,
          transform: [{ scale: pressed ? 0.98 : 1 }],
        },
        style,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={kind === 'primary' ? C.bg : C.text} />
      ) : (
        <Text style={{ fontFamily: F.uiBold, fontSize: 17, color: kind === 'primary' ? C.bg : C.text }}>{label}</Text>
      )}
    </Pressable>
  )
}

export function Sparkline({ data, width = 96, height = 28, color }: { data: number[]; width?: number; height?: number; color?: string }) {
  if (data.length < 2) return <View style={{ width, height }} />
  const min = Math.min(...data)
  const max = Math.max(...data)
  const span = max - min || 1
  const d = data.map((v, i) => `${i === 0 ? 'M' : 'L'}${((i / (data.length - 1)) * width).toFixed(1)},${(height - 2 - ((v - min) / span) * (height - 4)).toFixed(1)}`).join(' ')
  const stroke = color ?? (data.at(-1)! >= data[0] ? C.up : C.down)
  return (
    <Svg width={width} height={height}>
      <Path d={d} stroke={stroke} strokeWidth={1.75} fill="none" strokeLinejoin="round" strokeLinecap="round" />
    </Svg>
  )
}

/** Score that rolls to its new value. The one piece of motion in the app. */
export function RollingScore({ value, size = 64, color, duration = 450 }: { value: number; size?: number; color: string; duration?: number }) {
  const [shown, setShown] = useState(value)
  useEffect(() => {
    const from = shown
    const start = Date.now()
    let raf = 0
    const tick = () => {
      const t = Math.min(1, (Date.now() - start) / duration)
      const eased = 1 - Math.pow(1 - t, 3)
      setShown(from + (value - from) * eased)
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])
  const txt = (shown > 0.05 ? '+' : shown < -0.05 ? '−' : '') + Math.abs(shown).toFixed(1)
  return (
    <Text style={{ fontFamily: F.display, fontSize: size, lineHeight: size * 1.02, color, fontVariant: ['tabular-nums'] }} numberOfLines={1}>
      {txt}
    </Text>
  )
}

export function TokenBadge({ symbol, image, size = 36, ring }: { symbol: string; image?: string | null; size?: number; ring?: string }) {
  // Initials disc: images from token metadata can be anything, so we don't render remote images.
  void image
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: C.cardHi,
        borderWidth: ring ? 2 : 1,
        borderColor: ring ?? C.line,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text style={{ fontFamily: F.display, fontSize: size * 0.42, color: ring ?? C.dim }}>{symbol.slice(0, 2).toUpperCase()}</Text>
    </View>
  )
}

export function AttributionLine({ attribution, style }: { attribution: Attribution; style?: ViewStyle }) {
  return (
    <View style={[{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }, style]}>
      <Text accessibilityRole="link" onPress={() => Linking.openURL(attribution.price.url)} style={{ fontFamily: F.ui, fontSize: 12, color: C.faint, textDecorationLine: 'underline' }}>
        {attribution.price.text}
      </Text>
      <Text accessibilityRole="link" onPress={() => Linking.openURL(attribution.onchain.url)} style={{ fontFamily: F.ui, fontSize: 12, color: C.faint, textDecorationLine: 'underline' }}>
        {attribution.onchain.text}
      </Text>
    </View>
  )
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <View style={{ backgroundColor: 'rgba(255,122,107,0.08)', borderColor: 'rgba(255,122,107,0.35)', borderWidth: 1, borderRadius: 12, padding: 14, gap: 8 }}>
      <Body size={14} color={C.text}>
        {message}
      </Body>
      {onRetry ? (
        <Text accessibilityRole="button" onPress={onRetry} style={{ fontFamily: F.uiBold, fontSize: 14, color: C.you }}>
          Try again
        </Text>
      ) : null}
    </View>
  )
}

/** Stadium-light ellipse behind a hero number. */
export function Glow({ color, width = 280, height = 140 }: { color: string; width?: number; height?: number }) {
  return (
    <Svg width={width} height={height} style={{ position: 'absolute' }} pointerEvents="none">
      <Defs>
        <RadialGradient id="g" cx="50%" cy="50%" rx="50%" ry="50%">
          <Stop offset="0" stopColor={color} stopOpacity={0.35} />
          <Stop offset="1" stopColor={color} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Ellipse cx={width / 2} cy={height / 2} rx={width / 2} ry={height / 2} fill="url(#g)" />
    </Svg>
  )
}
