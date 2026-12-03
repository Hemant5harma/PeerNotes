import { useEffect, useState } from 'react'
import { AppState } from 'react-native'
import { call, onEvent } from '../api'

export function useSpaceUpdateRequired(spaceId: string | null): boolean {
  const [required, setRequired] = useState(false)
  useEffect(() => {
    setRequired(false)
    if (spaceId === null) return
    let alive = true
    let busy = false
    const refresh = async () => {
      if (busy || AppState.currentState !== 'active') return
      busy = true
      try {
        const statuses = await call<{ spaceId: string; state: string }[]>('sync.status')
        if (alive)
          setRequired(statuses.some((status) => status.spaceId === spaceId && status.state === 'update-required'))
      } catch {
        /* Keep the last known sync state while the backend is unavailable. */
      } finally {
        busy = false
      }
    }
    void refresh()
    // Interrupts have no dedicated RPC event; poll the local backend too.
    const timer = setInterval(() => {
      void refresh()
    }, 5000)
    const off = onEvent((name) => {
      if (name === 'space.changed' || name === 'spaces.changed') void refresh()
    })
    return () => {
      alive = false
      clearInterval(timer)
      off()
    }
  }, [spaceId])
  return required
}
