import '../global.css'

import { Archivo_400Regular, Archivo_500Medium, Archivo_700Bold, useFonts } from '@expo-google-fonts/archivo'
import { AtkinsonHyperlegibleMono_400Regular, AtkinsonHyperlegibleMono_700Bold } from '@expo-google-fonts/atkinson-hyperlegible-mono'
import { Stack } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'

import { AppProviders } from '@/features/core/data-access/app-providers'
import { usePushHandlers } from '@/features/dibs/push'
import { C, fontAssets } from '@/features/dibs/theme'

SplashScreen.preventAutoHideAsync().catch(() => {})

/** Lives inside the providers because it needs the query client. */
function PushHandlers() {
  usePushHandlers()
  return null
}

export default function Layout() {
  const [loaded, error] = useFonts({
    ...fontAssets,
    Archivo_400Regular,
    Archivo_500Medium,
    Archivo_700Bold,
    AtkinsonHyperlegibleMono_400Regular,
    AtkinsonHyperlegibleMono_700Bold,
  })
  useEffect(() => {
    if (loaded || error) SplashScreen.hideAsync().catch(() => {})
  }, [loaded, error])
  if (!loaded && !error) return null

  return (
    <AppProviders>
      <StatusBar style="light" />
      <PushHandlers />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: C.bg }, animation: 'fade' }} />
    </AppProviders>
  )
}
