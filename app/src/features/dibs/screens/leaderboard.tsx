import { useQuery } from '@tanstack/react-query'
import { router } from 'expo-router'
import { FlatList, Pressable, View } from 'react-native'

import { api, getSession } from '../api'
import { C, signed } from '../theme'
import { Body, Display, ErrorNote, Floodlit } from '../ui'

type Entry = { address: string; handle: string; score: number; played: number }

export function Leaderboard() {
  const me = getSession()?.address
  const board = useQuery({ queryKey: ['board'], queryFn: () => api<{ slate: string; entries: Entry[] }>('/leaderboard', { auth: false }) })
  return (
    <Floodlit>
      <View style={{ padding: 16, gap: 6 }}>
        <Pressable accessibilityRole="button" onPress={() => router.back()} hitSlop={12}>
          <Body size={14} weight="bold" color={C.dim}>
            Back
          </Body>
        </Pressable>
        <Display size={44}>LEADERBOARD</Display>
        <Body size={14} color={C.dim}>
          Best Daily Dibs Replay score per wallet{board.data ? ` on the ${board.data.slate} slate` : ''}. Everyone drafts from the same coins.
        </Body>
      </View>
      {board.error ? (
        <View style={{ padding: 16 }}>
          <ErrorNote message={(board.error as Error).message} onRetry={() => board.refetch()} />
        </View>
      ) : (
        <FlatList
          data={board.data?.entries ?? []}
          keyExtractor={(e) => e.address}
          contentContainerStyle={{ padding: 16, gap: 8 }}
          ListEmptyComponent={
            <Body size={14} color={C.dim}>
              {board.isLoading ? 'Loading…' : 'No finished matches on this slate yet. Yours could be first.'}
            </Body>
          }
          renderItem={({ item, index }) => {
            const mine = item.address === me
            return (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14, borderRadius: 14, backgroundColor: C.card, borderWidth: 1, borderColor: mine ? C.you : C.line }}>
                <Display size={28} color={index < 3 ? C.you : C.faint} style={{ width: 34 }}>
                  {index + 1}
                </Display>
                <View style={{ flex: 1 }}>
                  <Body size={15} weight="bold" color={mine ? C.you : C.text}>
                    {mine ? 'You' : item.handle}
                  </Body>
                  <Body size={12} color={C.faint}>
                    {item.played} {item.played === 1 ? 'match' : 'matches'}
                  </Body>
                </View>
                <Display size={28} color={item.score >= 0 ? C.up : C.down}>
                  {signed(item.score)}
                </Display>
              </View>
            )
          }}
        />
      )}
    </Floodlit>
  )
}
