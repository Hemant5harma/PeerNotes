import { useEffect } from 'react'
import { onEvent } from '../api'

export function useBackendEvent(name: string, cb: (data: unknown) => void) {
  useEffect(() => {
    return onEvent((eventName, data) => {
      if (eventName === name) cb(data)
    })
  }, [name, cb])
}
