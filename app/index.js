// index.js
import './polyfill'
import { registerWidgetTaskHandler } from 'react-native-android-widget'

import { widgetTaskHandler } from './src/features/dibs/widget/task'

registerWidgetTaskHandler(widgetTaskHandler)

import 'expo-router/entry'
