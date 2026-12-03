import { useCallback, useSyncExternalStore } from 'react'
import { getSetting, setSetting, subscribeSettings } from './settings-store'

export { initSettings, resetSettings, appliedKeys, allSettingValues } from './settings-store'

/** Read and write one setting. Writes apply instantly and persist. */
export function useSetting<T = unknown>(key: string): [value: T, setValue: (v: T) => void] {
  const value = useSyncExternalStore(
    subscribeSettings,
    () => getSetting<T>(key),
    () => getSetting<T>(key)
  )
  const set = useCallback(
    (v: T) => {
      void setSetting(key, v)
    },
    [key]
  )
  return [value, set]
}
