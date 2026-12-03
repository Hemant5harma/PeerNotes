// Account status shared by the first-run flow, Settings -> Account and the
// status bar. Refreshes on account.changed events.

import { useCallback, useEffect, useState } from 'react'
import { call, onEvent } from '../../api'

export type AccountDevice = {
  deviceId: string
  name: string
  platform: string | null
  kind: 'desktop' | 'phone' | 'server' | 'unknown'
  thisDevice: boolean
  online: boolean
  lastSeen: number
}

export type AccountStatus = {
  personId: string
  displayName: string
  deviceName: string
  phraseShown: boolean
  phraseSaved: boolean
  /** false on a device that does not hold the account key (add-device-keys) */
  hasAccountKey?: boolean
  account: { state: 'ready' | 'restoring' | 'waiting-for-devices' | 'interrupted'; since: number | null }
  devices: AccountDevice[]
}

export function useAccountStatus(): { status: AccountStatus | null; refresh: () => Promise<AccountStatus | null> } {
  const [status, setStatus] = useState<AccountStatus | null>(null)
  const refresh = useCallback(async () => {
    try {
      const s = await call<AccountStatus>('account.status', {})
      setStatus(s)
      return s
    } catch {
      return null
    }
  }, [])
  useEffect(() => {
    let stopped = false
    // The backend may still be starting (NOT_READY): retry until it answers.
    const load = async () => {
      for (let i = 0; i < 30 && !stopped; i++) {
        if (await refresh()) return
        await new Promise((r) => setTimeout(r, 1000))
      }
    }
    void load()
    const off = onEvent((name) => {
      if (name === 'account.changed') void refresh()
    })
    return () => {
      stopped = true
      off()
    }
  }, [refresh])
  return { status, refresh }
}

/** Use the platform already reported by account.status, or the renderer's OS. */
export function defaultDeviceName(person: string, platform: string = navigator.platform): string {
  const n = person.trim()
  const os = platform.toLowerCase()
  const device = /mac|darwin/.test(os) ? 'Mac' : /win/.test(os) ? 'Windows PC' : 'Linux PC'
  return n ? `${n}'s ${device}` : device
}
