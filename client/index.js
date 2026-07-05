// Standard Expo entry — registers the root component. `registerRootComponent`
// wraps App in a gesture handler + safe-area provider setup that matches
// `expo start` and `expo run:ios` behaviour.
import 'react-native-get-random-values'

import { registerRootComponent } from 'expo'

import App from './App'

registerRootComponent(App)
