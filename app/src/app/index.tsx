import { useState } from 'react'

import { getSession } from '@/features/dibs/api'
import { Home } from '@/features/dibs/screens/home'
import { Onboarding } from '@/features/dibs/screens/onboarding'

export default function Index() {
  const [signedIn, setSignedIn] = useState(() => !!getSession())
  return signedIn ? <Home /> : <Onboarding onSignedIn={() => setSignedIn(true)} />
}
