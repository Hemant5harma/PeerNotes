import React, { useEffect, useState } from 'react'
import { call, onEvent } from '../api'

export type DeviceVersionInfo = {
  deviceId: string
  writer: string
  personId?: string
  label: string
  app: string | null
  outdated: boolean
}

export function useDeviceVersions() {
  const [versions, setVersions] = useState<DeviceVersionInfo[]>([])
  useEffect(() => {
    let alive = true
    let request = 0
    async function load() {
      const current = ++request
      try {
        const reports = await call<DeviceVersionInfo[]>('devices.versions')
        if (alive && current === request) setVersions(reports)
      } catch {
        /* Unknown versions have no label; never block device management. */
      }
    }
    void load()
    const off = onEvent((name) => {
      if (name === 'versions.changed' || name === 'account.changed' || name === 'space.changed') void load()
    })
    return () => {
      alive = false
      off()
    }
  }, [])
  return versions
}

export function DeviceVersion({ version }: { version: DeviceVersionInfo | undefined }) {
  if (!version?.app) return null
  return (
    <span className="device-version">
      Version {version.app} {version.outdated ? <span className="tag update-needed">Update needed</span> : null}
    </span>
  )
}
