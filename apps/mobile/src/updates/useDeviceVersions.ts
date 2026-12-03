import { useCallback, useEffect, useRef, useState } from 'react'
import { call } from '../api'
import { useBackendEvent } from '../hooks/useBackendEvent'

export type DeviceVersion = { deviceId: string; app: string | null; outdated: boolean }

export function useDeviceVersions(): DeviceVersion[] {
  const [versions, setVersions] = useState<DeviceVersion[]>([])
  const revision = useRef(0)
  const refresh = useCallback(async () => {
    const request = ++revision.current
    try {
      const next = await call<DeviceVersion[]>('devices.versions')
      if (request === revision.current) setVersions(next)
    } catch {
      /* Old or temporarily unavailable backends leave unknown versions blank. */
    }
  }, [])
  useEffect(() => {
    const pending = revision
    void refresh()
    return () => {
      pending.current++
    }
  }, [refresh])
  useBackendEvent('versions.changed', refresh)
  useBackendEvent('account.changed', refresh)
  useBackendEvent('space.changed', refresh)
  return versions
}
