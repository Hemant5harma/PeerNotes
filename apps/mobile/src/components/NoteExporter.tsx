import React, { useEffect, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'

import editorHtml from '../generated/editorHtml'
import type { AttachmentInfo } from './noteinfo/useNoteInfo'

export type NoteExportFormat = 'pdf' | 'md' | 'txt'

type NoteExportInput = {
  format: NoteExportFormat
  name: string
  body: string
  attachments: Pick<AttachmentInfo, 'hash' | 'name' | 'mime' | 'size'>[]
  noteTitles: string[]
  webImages: boolean
  loadAttachment: (hash: string) => Promise<string | null>
}

type NoteExportResult = { content: string; missing: number }

type ExportRequest = {
  id: string
  input: NoteExportInput
  sent: boolean
  finish: (result: NoteExportResult | Error) => void
}

const source = { html: editorHtml }
let nextId = 0
let requestExport: ((input: NoteExportInput) => Promise<NoteExportResult>) | undefined

export function requestNoteExport(input: NoteExportInput): Promise<NoteExportResult> {
  return requestExport?.(input) ?? Promise.reject(new Error('The note exporter is unavailable.'))
}

export function NoteExporter() {
  const active = useRef<ExportRequest | null>(null)
  const web = useRef<React.ElementRef<typeof WebView>>(null)
  const [request, setRequest] = useState<ExportRequest | null>(null)

  useEffect(() => {
    const start = (input: NoteExportInput) => {
      if (active.current) return Promise.reject(new Error('Another note export is already in progress.'))
      return new Promise<NoteExportResult>((resolve, reject) => {
        const id = String(++nextId)
        const timer = setTimeout(() => finish(new Error('Preparing the note timed out.')), 60000)
        const finish = (result: NoteExportResult | Error) => {
          if (active.current?.id !== id) return
          clearTimeout(timer)
          active.current = null
          if (requestExport === start) setRequest(null)
          if (result instanceof Error) reject(result)
          else resolve(result)
        }
        const job = { id, input, sent: false, finish }
        active.current = job
        setRequest(job)
      })
    }
    requestExport = start
    return () => {
      if (requestExport === start) requestExport = undefined
      active.current?.finish(new Error('The note exporter closed.'))
    }
  }, [])

  if (!request) return null

  const { id, input, finish } = request
  const send = (type: string, payload: object) => {
    if (active.current !== request) return
    const json = JSON.stringify({ type, payload })
    web.current?.injectJavaScript(`window.__pnReceive && window.__pnReceive(${JSON.stringify(json)});true;`)
  }

  const onMessage = (event: WebViewMessageEvent) => {
    if (active.current !== request) return
    let message
    try {
      message = JSON.parse(event.nativeEvent.data)
    } catch {
      return
    }
    if (message?.type === 'ready' && !request.sent) {
      request.sent = true
      const { format, name, body, attachments, noteTitles, webImages } = input
      send('exportNote', { id, format, name, body, attachments, noteTitles, webImages })
    } else if (message?.type === 'loadMermaid') {
      // The page leaves Mermaid to its host, so notes without diagrams never load it.
      void import('../generated/mermaidJs').then(({ default: mermaidJs }) => {
        if (active.current === request) web.current?.injectJavaScript(mermaidJs)
      }, fail)
    } else if (request.sent && message?.payload?.id === id) {
      const { payload } = message
      if (message.type === 'exportAttachment' && typeof payload.hash === 'string') {
        const { hash } = payload
        const reply = (dataUrl: string | null) => send('exportAttachmentData', { id, hash, dataUrl })
        void input.loadAttachment(hash).then(reply, () => reply(null))
      } else if (message.type === 'exportNoteResult') {
        if (typeof payload.error === 'string') finish(new Error(payload.error))
        else if (typeof payload.content === 'string' && Number.isInteger(payload.missing) && payload.missing >= 0) {
          finish({ content: payload.content, missing: payload.missing })
        } else {
          finish(new Error('The note exporter returned an invalid result.'))
        }
      }
    }
  }

  const fail = () => finish(new Error('The note exporter stopped. Try again.'))

  return (
    <View
      style={styles.offscreen}
      pointerEvents="none"
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <WebView
        key={id}
        ref={web}
        source={source}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled={false}
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        setSupportMultipleWindows={false}
        mixedContentMode="never"
        onShouldStartLoadWithRequest={({ url }) => url === 'about:blank'}
        onMessage={onMessage}
        onError={fail}
        onRenderProcessGone={fail}
        keyboardDisplayRequiresUserAction={false}
        hideKeyboardAccessoryView
        automaticallyAdjustContentInsets={false}
        overScrollMode="never"
        setBuiltInZoomControls={false}
        scalesPageToFit={false}
        textZoom={100}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  offscreen: { position: 'absolute', top: -2, left: 0, width: 700, height: 1 }
})
