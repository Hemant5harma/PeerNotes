import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Keyboard } from 'react-native'
import { DRAWING_NAME, readTarget, type DrawingTarget } from './attachment'

export function useDrawingEditor(
  enabled: boolean,
  post: (type: string, payload: object) => void,
  flush: () => Promise<boolean>,
  renderer: number
) {
  const [session, setSession] = useState<{ target?: DrawingTarget } | null>(null)
  const allowed = useRef(enabled)
  allowed.current = enabled
  const requestId = useRef(0)
  const images = useRef<Set<string> | null>(null)
  const request = useRef<{ id: number; finish: (reply?: unknown) => void } | null>(null)
  const applied = useRef<{ hash: string; target: DrawingTarget; fallback: boolean } | null>(null)

  useEffect(() => {
    if (!enabled) return
    return () => request.current?.finish()
  }, [enabled, renderer])

  const askEditor = useCallback(
    (name: string, arg: object) => {
      request.current?.finish()
      return new Promise<unknown>((resolve) => {
        const id = ++requestId.current
        const timer = setTimeout(() => finish(), 5000)
        function finish(reply?: unknown) {
          clearTimeout(timer)
          if (request.current?.id === id) request.current = null
          resolve(reply)
        }
        request.current = { id, finish }
        post('command', { name, arg: JSON.stringify(arg), reqId: id })
      })
    },
    [post]
  )

  const reply = useCallback((id: unknown, value: unknown) => {
    const pending = request.current
    if (pending && pending.id === id) pending.finish(value)
  }, [])

  const rememberImages = useCallback((attachments: { hash: string; mime: string; name: string }[]) => {
    images.current = new Set(
      attachments.filter((a) => a.mime === 'image/png' && a.name === DRAWING_NAME).map((a) => a.hash)
    )
  }, [])

  const open = useCallback(
    (target?: DrawingTarget) => {
      if (!allowed.current) return
      Keyboard.dismiss()
      post('command', { name: 'blur' })
      applied.current = null
      setSession({ target })
    },
    [post]
  )

  const offerEdit = useCallback(
    (hash: string, pos: unknown, view: () => void) => {
      if (!allowed.current || typeof pos !== 'number' || !images.current?.has(hash)) return false
      void askEditor('drawingAnchor', { hash, pos }).then((value) => {
        if (!allowed.current) return
        const target = readTarget(value)
        if (!target) {
          view()
          return
        }
        Alert.alert('Drawing', undefined, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'View image', onPress: view },
          { text: 'Edit drawing', onPress: () => open(target) }
        ])
      })
      return true
    },
    [askEditor, open]
  )

  const save = async (hash: string, target?: DrawingTarget) => {
    if (!allowed.current) throw new Error('Drawing is read only')
    const previous = applied.current
    if (!previous || previous.hash !== hash) {
      const reply = await askEditor('drawingSave', { hash, target: previous?.target ?? target })
      const next = readTarget(reply)
      if (!next) throw new Error('Drawing link could not be saved')
      applied.current = { hash, target: next, fallback: Boolean((reply as { fallback?: boolean }).fallback) }
    }
    if (!(await flush())) throw new Error('Drawing link could not be saved')
    images.current?.add(hash)
    return applied.current?.fallback === true
  }

  return { session, open, offerEdit, reply, rememberImages, save, close: () => setSession(null) }
}
