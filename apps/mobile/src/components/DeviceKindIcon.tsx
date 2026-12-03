// The icon for a linked device, by the kind core derives from its platform:
// a computer for desktops, a server for the always-on server peer, a phone
// otherwise. Shared by Settings (account section) and the Devices screen.
import React from 'react'
import { Monitor, Server, Smartphone } from 'lucide-react-native'

import type { AccountDevice } from '../account'

type Props = {
  kind: AccountDevice['kind']
  color: string
  size?: number
}

export function DeviceKindIcon({ kind, color, size = 20 }: Props) {
  if (kind === 'server')
    return <Server size={size} color={color} strokeWidth={1.75} accessibilityLabel="Always-on server" />
  if (kind === 'desktop') return <Monitor size={size} color={color} strokeWidth={1.75} accessibilityLabel="Computer" />
  return <Smartphone size={size} color={color} strokeWidth={1.75} accessibilityLabel="Phone" />
}
