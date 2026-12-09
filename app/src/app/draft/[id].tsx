import { useLocalSearchParams } from 'expo-router'

import { Draft } from '@/features/dibs/screens/draft'

export default function DraftRoute() {
  const { id } = useLocalSearchParams<{ id: string }>()
  return <Draft id={id} />
}
