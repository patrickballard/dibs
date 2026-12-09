// Push notifications for friend matches ("you're on the clock", "they locked", "full time").
// Sent by the API through Firebase Cloud Messaging to this device's FCM token.
import { useQueryClient } from '@tanstack/react-query'
import * as Notifications from 'expo-notifications'
import { router } from 'expo-router'
import { useEffect } from 'react'
import { Platform } from 'react-native'

import { api, getSession } from './api'
import { refreshWidget } from './widget/task'

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
})

/**
 * Registers this device for match notifications. With `ask`, shows Android's permission prompt if
 * needed; without it, only refreshes the token when permission was already given.
 */
export async function registerForPush({ ask }: { ask: boolean }): Promise<boolean> {
  if (Platform.OS !== 'android' || !getSession()) return false
  try {
    await Notifications.setNotificationChannelAsync('matches', {
      name: 'Match updates',
      description: 'Your turn to pick, lineups locked, and results.',
      importance: Notifications.AndroidImportance.HIGH,
      lightColor: '#FFB040',
    })
    let { status } = await Notifications.getPermissionsAsync()
    if (status !== 'granted' && ask) status = (await Notifications.requestPermissionsAsync()).status
    if (status !== 'granted') return false
    const { data } = await Notifications.getDevicePushTokenAsync()
    await api('/me/push', { body: { token: String(data) } })
    return true
  } catch (e) {
    console.warn('push registration failed', String(e))
    return false
  }
}

function openFrom(data: Record<string, unknown> | undefined) {
  const id = typeof data?.matchId === 'string' ? data.matchId : null
  if (id) router.push(`/draft/${id}`)
}

/** Keeps screens and the widget fresh when a notification arrives, and opens the match when one is tapped. */
export function usePushHandlers() {
  const qc = useQueryClient()
  const last = Notifications.useLastNotificationResponse()
  useEffect(() => {
    registerForPush({ ask: false })
    const received = Notifications.addNotificationReceivedListener((n) => {
      const id = n.request.content.data?.matchId
      if (typeof id === 'string') qc.invalidateQueries({ queryKey: ['match', id] })
      qc.invalidateQueries({ queryKey: ['mine'] })
      refreshWidget()
    })
    return () => received.remove()
  }, [qc])
  useEffect(() => {
    if (last?.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER) openFrom(last.notification.request.content.data)
  }, [last])
}
