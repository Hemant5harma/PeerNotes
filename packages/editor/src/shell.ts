// Single-file WebView shell for PeerNotes.
//
// This module is the entry point for the esbuild bundle that produces
// `dist/editor.html`. It mounts a bare CodeMirror editor, wires it to the RN
// host over postMessage, and runs inside a plain HTML page.

import { createBridge, createNoteExportHandler, mountEditorBridge, shellCallbacks } from './bridge.ts'

const ATTACHMENT_RESOLVE_TIMEOUT_MS = 30000
const INSERT_IMAGE_TIMEOUT_MS = 120000
const COPY_TEXT_TIMEOUT_MS = 5000

interface PendingResolve {
  resolve: (dataUrl: string | null) => void
  reject: (err: unknown) => void
  timer: ReturnType<typeof setTimeout>
}

interface PendingInsertImage {
  resolve: (hash: string) => void
  reject: (err: unknown) => void
  timer: ReturnType<typeof setTimeout>
}

function start() {
  const editorRoot = document.getElementById('editor-root')
  if (!editorRoot) {
    console.warn('PeerNotes shell: #editor-root not found')
    return
  }

  let nextReqId = 1
  const uploadSession = Array.from(crypto.getRandomValues(new Uint32Array(4)), (word) => word.toString(16)).join('-')
  const pendingResolves = new Map<number, PendingResolve>()
  const pendingInsertImages = new Map<string, PendingInsertImage>()

  const resolveAttachment = (hash: string): Promise<string | null> => {
    return new Promise((resolve, reject) => {
      const reqId = nextReqId++
      const timer = setTimeout(() => {
        pendingResolves.delete(reqId)
        reject(new Error('Attachment resolve timeout'))
      }, ATTACHMENT_RESOLVE_TIMEOUT_MS)
      pendingResolves.set(reqId, { resolve, reject, timer })
      bridge.post({ type: 'resolveAttachment', payload: { reqId, hash } })
    })
  }

  const insertImage = (file: {
    name: string
    mime: string
    base64: string
    width: number
    height: number
  }): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reqId = `${uploadSession}:${nextReqId++}`
      const timer = setTimeout(() => {
        pendingInsertImages.delete(reqId)
        reject(new Error('insertImage timeout'))
      }, INSERT_IMAGE_TIMEOUT_MS)
      pendingInsertImages.set(reqId, {
        resolve,
        reject,
        timer
      })
      bridge.post({
        type: 'insertImage',
        payload: {
          reqId,
          name: file.name,
          mime: file.mime,
          base64: file.base64,
          width: file.width,
          height: file.height
        }
      })
    })
  }

  const pendingCopies = new Map<string, (ok: boolean) => void>()
  const copyText = (text: string): Promise<boolean> =>
    new Promise((resolve) => {
      const reqId = `${uploadSession}:${nextReqId++}`
      const timer = setTimeout(() => {
        pendingCopies.delete(reqId)
        resolve(false)
      }, COPY_TEXT_TIMEOUT_MS)
      pendingCopies.set(reqId, (ok) => {
        clearTimeout(timer)
        pendingCopies.delete(reqId)
        resolve(ok)
      })
      bridge.post({ type: 'copyText', payload: { reqId, text } })
    })

  const pendingHeadings = new Map<number, (headings: string[]) => void>()
  const getNoteHeadings = (title: string): Promise<string[]> =>
    new Promise((resolve) => {
      const reqId = nextReqId++
      const timeout = setTimeout(() => {
        pendingHeadings.delete(reqId)
        resolve([])
      }, 5000)
      pendingHeadings.set(reqId, (headings) => {
        clearTimeout(timeout)
        pendingHeadings.delete(reqId)
        resolve(headings)
      })
      bridge.post({ type: 'noteHeadings', payload: { reqId, title } })
    })

  const handleExport = createNoteExportHandler((msg) => bridge.post(msg))
  const bridge = createBridge({
    onMessage: (msg) => {
      if (handleExport(msg)) return
      if (msg.type === 'noteHeadingsResult') {
        const { reqId, headings } = (msg.payload ?? {}) as { reqId?: unknown; headings?: unknown }
        if (typeof reqId === 'number' && Array.isArray(headings)) {
          pendingHeadings.get(reqId)?.(headings.filter((heading): heading is string => typeof heading === 'string'))
        }
        return
      }
      if (msg.type === 'copyTextResult') {
        const { reqId, ok } = msg.payload as { reqId?: string; ok?: boolean }
        if (typeof reqId === 'string') pendingCopies.get(reqId)?.(ok === true)
        return
      }
      if (msg.type === 'attachmentData') {
        const payload = msg.payload as { reqId?: number; dataUrl?: string | null }
        const reqIdOrNull = typeof payload.reqId === 'number' ? payload.reqId : null
        const pending = reqIdOrNull === null ? undefined : pendingResolves.get(reqIdOrNull)
        if (pending && reqIdOrNull !== null) {
          clearTimeout(pending.timer)
          pendingResolves.delete(reqIdOrNull)
          pending.resolve(payload.dataUrl ?? null)
        }
        return
      }
      if (msg.type === 'insertImageResult') {
        const payload = msg.payload as { reqId?: string; hash?: string | null; error?: string }
        if (typeof payload.reqId !== 'string') return
        const pending = pendingInsertImages.get(payload.reqId)
        if (pending) {
          clearTimeout(pending.timer)
          pendingInsertImages.delete(payload.reqId)
          if (typeof payload.error === 'string' && payload.error) {
            pending.reject(new Error(payload.error))
          } else if (typeof payload.hash === 'string' && payload.hash) {
            pending.resolve(payload.hash)
          } else {
            pending.reject(new Error('insertImage failed'))
          }
        }
        return
      }
      controller.handle(msg)
    }
  })

  const controller = mountEditorBridge({
    root: editorRoot,
    ...shellCallbacks((msg) => bridge.post(msg)),
    onResolveAttachment: resolveAttachment,
    onInsertImage: insertImage,
    getNoteHeadings,
    onCopyText: copyText
  })

  const handleMessage = (event: MessageEvent | Event) => {
    const data = (event as MessageEvent).data
    if (typeof data === 'string') {
      bridge.receive(data)
    }
  }

  // Deterministic entry point for hosts that inject JS (react-native-webview's
  // injectJavaScript): avoids the platform differences of message events.
  ;(window as unknown as { __pnReceive: (data: string) => void }).__pnReceive = (data) => {
    try {
      bridge.receive(data)
    } catch (err) {
      console.warn('PeerNotes shell: bad bridge message', err)
    }
  }

  // React Native WebView on Android dispatches on `document`;
  // standard MessageChannel/Web hosts use `window`.
  window.addEventListener('message', handleMessage as EventListener)
  document.addEventListener('message', handleMessage as EventListener)
  bridge.post({ type: 'ready', payload: {} })
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start)
} else {
  start()
}
