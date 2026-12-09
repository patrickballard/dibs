'use no memo'
import { Platform } from 'react-native'
import { requestWidgetUpdate, type WidgetTaskHandlerProps } from 'react-native-android-widget'

import { api, getSession } from '../api'
import { MatchWidget, type WidgetMatch } from './match-widget'

export const WIDGET_NAME = 'Match'

async function load(): Promise<{ match: WidgetMatch | null; signedIn: boolean }> {
  if (!getSession()) return { match: null, signedIn: false }
  try {
    const { match } = await api<{ match: WidgetMatch | null }>('/me/widget')
    return { match, signedIn: true }
  } catch {
    return { match: null, signedIn: !!getSession() }
  }
}

/** Runs headless when Android asks the widget to draw (added, periodic update, resized). */
export async function widgetTaskHandler(props: WidgetTaskHandlerProps) {
  if (props.widgetAction === 'WIDGET_DELETED') return
  const data = await load()
  props.renderWidget(<MatchWidget {...data} />)
}

/** Redraws any widgets on the home screen now. Safe to call when none are placed. */
export async function refreshWidget() {
  if (Platform.OS !== 'android') return
  const data = await load()
  await requestWidgetUpdate({ widgetName: WIDGET_NAME, renderWidget: () => <MatchWidget {...data} />, widgetNotFound: () => {} }).catch(() => {})
}
