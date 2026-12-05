import { useEffect, useRef } from 'react'
import { onEvent } from '../api'

const DEBOUNCE_MS = 300

// Live lists: call `refresh` (debounced) when the core
// reports `spaces.changed`, or `space.changed` for `spaceId` (any space when
// `spaceId` is undefined). Set `includeCollection` to false if the caller
// handles catalogue changes itself. `refresh` must only read, or
// the resulting change event would loop. `enabled=false` skips events (e.g.
// the screen is buried in the stack; it refetches itself when it resurfaces).
export function useLiveRefresh(
  refresh: () => void,
  opts: { spaceId?: string; enabled?: boolean; includeCollection?: boolean } = {}
) {
  const { spaceId, enabled = true, includeCollection = true } = opts
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

  useEffect(() => {
    if (!enabled) return undefined
    let timer: ReturnType<typeof setTimeout> | null = null
    const schedule = () => {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        refreshRef.current()
      }, DEBOUNCE_MS)
    }
    const off = onEvent((name, data) => {
      if (name === 'spaces.changed' && includeCollection) schedule()
      else if (name === 'space.changed') {
        const id = (data as { spaceId?: string } | undefined)?.spaceId
        if (spaceId === undefined || id === spaceId) schedule()
      }
    })
    return () => {
      off()
      if (timer !== null) clearTimeout(timer)
    }
  }, [spaceId, enabled, includeCollection])
}
