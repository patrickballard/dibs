import { useLocalSearchParams } from 'expo-router'

import { Join } from '@/features/dibs/screens/join'

export default function JoinRoute() {
  const { id } = useLocalSearchParams<{ id: string }>()
  return <Join id={id} />
}
