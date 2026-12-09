import { useLocalSearchParams } from 'expo-router'

import { MatchScreen } from '@/features/dibs/screens/match'

export default function MatchRoute() {
  const { id, race } = useLocalSearchParams<{ id: string; race?: string }>()
  return <MatchScreen id={id} race={race === '1'} />
}
