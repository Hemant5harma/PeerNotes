import { useEffect, useRef } from 'react'
import { onEvent } from '../api'

export function useBackendEvent(name: string, cb: (data: unknown) => void) {
  const cbRef = useRef(cb)
  cbRef.current = cb

  useEffect(() => {
    return onEvent((eventName, data) => {
      if (eventName === name) cbRef.current(data)
    })
  }, [name])
}
