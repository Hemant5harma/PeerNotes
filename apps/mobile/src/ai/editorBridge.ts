import { useCallback, useRef } from 'react'

export type EditorSnapshot = { text: string; selection: { from: number; to: number; text: string } }
export type AiEdit = { from: number; to: number; expected: string; insert: string; expectedLength: number }

export function useAiEditorBridge(post: (type: string, payload: object) => void) {
  const id = useRef(0)
  const pending = useRef(new Map<number, (type: string, payload: object) => void>())
  const accept = useCallback((type: string, payload: { reqId?: number | string }) => {
    if (typeof payload.reqId === 'number') pending.current.get(payload.reqId)?.(type, payload)
  }, [])
  const send = useCallback(
    (type: string, reply: string, payload: object, signal: AbortSignal) =>
      new Promise<object | null>((resolve) => {
        if (signal.aborted) {
          resolve(null)
          return
        }
        const reqId = ++id.current
        const cancel = () => finish(null)
        const timer = setTimeout(cancel, 4000)
        const finish = (value: object | null) => {
          clearTimeout(timer)
          signal.removeEventListener('abort', cancel)
          pending.current.delete(reqId)
          resolve(value)
        }
        pending.current.set(reqId, (name, value) => {
          if (name === reply) finish(value)
        })
        signal.addEventListener('abort', cancel, { once: true })
        post(type, { ...payload, reqId })
      }),
    [post]
  )
  return {
    accept,
    snapshot: async (signal: AbortSignal) => {
      const value = (await send('getAiEditorState', 'aiEditorState', {}, signal)) as Partial<EditorSnapshot> | null
      const selection = value?.selection
      if (
        typeof value?.text !== 'string' ||
        !selection ||
        !Number.isSafeInteger(selection.from) ||
        !Number.isSafeInteger(selection.to) ||
        selection.from < 0 ||
        selection.to < selection.from ||
        selection.to > value.text.length ||
        selection.text !== value.text.slice(selection.from, selection.to)
      )
        return null
      return { text: value.text, selection }
    },
    apply: async (edit: AiEdit, signal: AbortSignal) => {
      const result = (await send('applyAiEdit', 'aiEditResult', edit, signal)) as { ok?: boolean } | null
      return result?.ok === true
    }
  }
}
