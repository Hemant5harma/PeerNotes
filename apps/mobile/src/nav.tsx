import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { BackHandler } from 'react-native'
import { useUpdaterLifecycle } from './updates'

export type Route = { name: string; params?: any }

/** Params for the full-screen attachment image viewer. */
export type ImageViewerParams = { spaceId: string; hash: string }

/** Params for the "About this note" right-panel overlay. */
export type NoteInfoParams = { spaceId?: string; noteId?: string }

type BackHandlerFn = () => boolean
type BackLayer = 'screen' | 'overlay'
type BeforePopFn = () => Promise<boolean>

type NavContextValue = {
  stack: Route[]
  current: Route
  push: (name: string, params?: any) => Promise<void>
  pop: () => Promise<void>
  replace: (name: string, params?: any) => Promise<void>
  reset: (name: string, params?: any) => Promise<void>
  registerBackHandler: (handler: BackHandlerFn, layer?: BackLayer) => () => void
  registerBeforePop: (handler: BeforePopFn) => () => void
}

const NavContext = React.createContext<NavContextValue | null>(null)

export function useNav(): NavContextValue {
  const ctx = useContext(NavContext)
  if (ctx === null) {
    throw new Error('useNav must be used within a NavProvider')
  }
  return ctx
}

/** Register a one-time back action, e.g. closing an open sheet or menu. */
export function useBackHandler(handler: BackHandlerFn, layer: BackLayer = 'screen'): void {
  const { registerBackHandler } = useNav()
  useEffect(() => registerBackHandler(handler, layer), [handler, layer, registerBackHandler])
}

/** Register an async gate that runs before any pop/replace/reset. */
export function useBeforePop(handler: BeforePopFn): void {
  const { registerBeforePop } = useNav()
  useEffect(() => registerBeforePop(handler), [handler, registerBeforePop])
}

export function NavProvider({ initial, children }: { initial: string; children: React.ReactNode }) {
  const [stack, setStack] = useState<Route[]>([{ name: initial, params: {} }])
  const backHandlers = useRef<BackHandlerFn[]>([])
  const overlayBackHandlers = useRef<BackHandlerFn[]>([])
  const beforePopHandlers = useRef<BeforePopFn[]>([])

  const pushInternal = useCallback((name: string, params: any = {}) => {
    setStack((prev) => [...prev, { name, params }])
  }, [])

  const popInternal = useCallback(() => {
    setStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev))
  }, [])

  const replaceInternal = useCallback((name: string, params: any = {}) => {
    setStack((prev) => [...prev.slice(0, -1), { name, params }])
  }, [])

  const resetInternal = useCallback((name: string, params: any = {}) => {
    setStack([{ name, params }])
  }, [])

  const current = useMemo(() => stack[stack.length - 1], [stack])
  useUpdaterLifecycle(current.name !== 'starting')

  const registerBackHandler = useCallback((handler: BackHandlerFn, layer: BackLayer = 'screen') => {
    const handlers = layer === 'overlay' ? overlayBackHandlers : backHandlers
    handlers.current.push(handler)
    return () => {
      handlers.current = handlers.current.filter((h) => h !== handler)
    }
  }, [])

  const registerBeforePop = useCallback((handler: BeforePopFn) => {
    beforePopHandlers.current.push(handler)
    return () => {
      beforePopHandlers.current = beforePopHandlers.current.filter((h) => h !== handler)
    }
  }, [])

  const runBeforePop = useCallback(async (): Promise<boolean> => {
    const handlers = [...beforePopHandlers.current]
    for (const h of handlers) {
      try {
        if (!(await h())) return false
      } catch {
        return false
      }
    }
    return true
  }, [])

  const push = useCallback(
    async (name: string, params: any = {}) => {
      if (await runBeforePop()) pushInternal(name, params)
    },
    [runBeforePop, pushInternal]
  )

  const pop = useCallback(async () => {
    if (await runBeforePop()) popInternal()
  }, [runBeforePop, popInternal])

  const replace = useCallback(
    async (name: string, params: any = {}) => {
      if (await runBeforePop()) replaceInternal(name, params)
    },
    [runBeforePop, replaceInternal]
  )

  const reset = useCallback(
    async (name: string, params: any = {}) => {
      if (await runBeforePop()) resetInternal(name, params)
    },
    [runBeforePop, resetInternal]
  )

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const handlers = [...backHandlers.current, ...overlayBackHandlers.current]
      for (let i = handlers.length - 1; i >= 0; i--) {
        if (handlers[i]()) return true
      }

      // Let async gates (e.g. the editor flush) run before the actual back action.
      if (beforePopHandlers.current.length > 0) {
        void runBeforePop().then((ok) => {
          if (!ok) return
          if (stack.length > 1) {
            popInternal()
          } else if (current.name !== 'home') {
            resetInternal('home')
          }
        })
        return true
      }

      if (stack.length > 1) {
        popInternal()
        return true
      }
      if (current.name !== 'home') {
        resetInternal('home')
        return true
      }
      return false
    })
    return () => sub.remove()
  }, [stack, current, popInternal, resetInternal, runBeforePop])

  const value = useMemo(
    () => ({ stack, current, push, pop, replace, reset, registerBackHandler, registerBeforePop }),
    [stack, current, push, pop, replace, reset, registerBackHandler, registerBeforePop]
  )

  return <NavContext.Provider value={value}>{children}</NavContext.Provider>
}
