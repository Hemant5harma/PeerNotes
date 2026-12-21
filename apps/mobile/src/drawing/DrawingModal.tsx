import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Modal, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import { File, Paths } from 'expo-file-system'
import * as b4a from 'b4a'
import { call } from '../api'
import { registerFlush } from '../lifecycle'
import { ActionPanel, ActionRow } from '../components/NoteActionsSheet'
import { RotateCcw, X } from 'lucide-react-native'
import { useTheme } from '../theme'
import drawingHtml from '../generated/drawingHtml'
import { parseDrawing, type Drawing } from './model'
import { DRAWING_NAME, sameDrawingTarget, type DrawingTarget } from './attachment'
import { drawingImageScale, MAX_PNG_BYTES, readDrawingChunk } from './png'
import { createDrawingRecovery, drawingRecoveryKey } from './recovery'

// A local base URL lets WebView expose secure-context pointer APIs to the inline page.
const DRAWING_URL = 'file:///android_asset/peernotes-drawing.html'
const SOURCE = { html: drawingHtml, baseUrl: DRAWING_URL }
const ATTACHMENT_TIMEOUT = { timeoutMs: 120000 }
const MAX_BASE64 = Math.ceil(MAX_PNG_BYTES / 3) * 4
const MAX_MESSAGE = MAX_BASE64 + 1024

type Props = {
  spaceId: string
  noteId: string
  target?: DrawingTarget
  writable: boolean
  save: (hash: string, target?: DrawingTarget) => Promise<boolean>
  close: () => void
}

export default function DrawingModal({ spaceId, noteId, target, writable, save, close: onClose }: Props) {
  const theme = useTheme()
  const [recovery] = useState(() => {
    const key = drawingRecoveryKey(spaceId, noteId)
    return createDrawingRecovery(new File(Paths.document, key + '-0.json'), new File(Paths.document, key + '-1.json'))
  })
  const [draft] = useState(() => recovery.read())
  const [initial, setInitial] = useState<{ drawing?: Drawing; target?: DrawingTarget; recovered: boolean } | null>(
    () => (target || draft ? null : { recovered: false })
  )
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(draft ? null : 0)
  const asked = useRef(false)
  const web = useRef<React.ElementRef<typeof WebView>>(null)
  const saving = useRef(false)
  const closed = useRef(false)
  const checkpointFailed = useRef(false)
  const checkpointWaiter = useRef<() => void>(undefined)

  useEffect(() => {
    if (attempt === null || !target) return
    let active = true
    void call<{ mime: string; data: string }>('attachment.get', { spaceId, hash: target.hash }, ATTACHMENT_TIMEOUT)
      .then(({ mime, data }) => {
        if (!active) return
        const drawing =
          mime === 'image/png' && typeof data === 'string' && data.length <= MAX_BASE64
            ? readDrawingChunk(b4a.from(data, 'base64'))
            : null
        if (drawing) setInitial({ drawing, target, recovered: false })
        else setFailed(true)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [spaceId, target, attempt])

  const run = useCallback((method: string, ...args: unknown[]) => {
    web.current?.injectJavaScript(
      'window.' + method + '?.(' + args.map((value) => JSON.stringify(value)).join(',') + ');true;'
    )
  }, [])

  useEffect(() => {
    if (!initial) return
    return registerFlush(
      () =>
        new Promise<void>((resolve) => {
          checkpointWaiter.current?.()
          const timeout = setTimeout(() => checkpointWaiter.current?.(), 400)
          checkpointWaiter.current = () => {
            clearTimeout(timeout)
            checkpointWaiter.current = undefined
            resolve()
          }
          run('pnDrawingCheckpoint')
        })
    )
  }, [initial, run])

  const close = () => {
    closed.current = true
    onClose()
  }

  const requestClose = () => {
    if (saving.current) return
    if (web.current) run('pnDrawingCancel')
    else close()
  }

  const discard = () => {
    try {
      recovery.discard()
      checkpointFailed.current = false
      return true
    } catch {
      return false
    }
  }

  const onMessage = (event: WebViewMessageEvent) => {
    if (closed.current || event.nativeEvent.data.length > MAX_MESSAGE) return
    let msg: { type?: string; dirty?: boolean; drawing?: string; data?: string; width?: number; height?: number }
    try {
      msg = JSON.parse(event.nativeEvent.data)
    } catch {
      return
    }
    if (!msg || !initial) return
    if (msg.type === 'ready') {
      run('pnDrawingInit', JSON.stringify(initial.drawing ?? null), theme.variant === 'dark', initial.recovered, {
        text: theme.colors.text,
        background: theme.colors.paper,
        border: theme.colors.borderStrong
      })
    } else if (msg.type === 'draft' && typeof msg.drawing === 'string') {
      const drawing = parseDrawing(msg.drawing)
      if (!drawing) return
      try {
        recovery.write(drawing, initial.target)
        checkpointFailed.current = false
        run('pnDrawingCheckpointSaved')
      } catch {
        checkpointFailed.current = true
        run('pnDrawingCheckpointFailed')
      }
    } else if (msg.type === 'checkpointed') {
      checkpointWaiter.current?.()
    } else if (msg.type === 'cancel') {
      if (saving.current) return
      if (!msg.dirty) close()
      else {
        const keepEditing = () => run('pnDrawingKeepEditing')
        const canKeep = !checkpointFailed.current
        Alert.alert(
          'Close drawing?',
          canKeep
            ? 'Close keeps a copy on this device. Discard deletes your unfinished work.'
            : 'Couldn’t keep a copy on this device. Keep editing or discard your unfinished work.',
          [
            {
              text: 'Discard',
              style: 'destructive',
              onPress: () => {
                if (discard()) close()
                else {
                  keepEditing()
                  Alert.alert('Couldn’t discard the drawing', 'Try again.')
                }
              }
            },
            { text: 'Keep editing', style: 'cancel', onPress: keepEditing },
            ...(canKeep ? [{ text: 'Close', onPress: close }] : [])
          ],
          { cancelable: true, onDismiss: keepEditing }
        )
      }
    } else if (
      msg.type === 'save' &&
      typeof msg.data === 'string' &&
      msg.data.length <= MAX_BASE64 &&
      drawingImageScale(msg.width, msg.height) &&
      !saving.current
    ) {
      const { data, width, height } = msg
      saving.current = true
      void (async () => {
        try {
          if (!writable) throw new Error('Drawing is read only')
          const { hash } = await call<{ hash: string }>(
            'attachment.put',
            { spaceId, name: DRAWING_NAME, mime: 'image/png', data, width, height },
            ATTACHMENT_TIMEOUT
          )
          const fallback = await save(hash, initial.target)
          close()
          try {
            recovery.clearAfterSave()
          } catch {
            Alert.alert('Drawing saved', 'A copy is still on this device.')
            return
          }
          if (fallback) Alert.alert('Drawing added', 'The original image link was gone. A new image was added.')
        } catch {
          run('pnDrawingSaveFailed')
        } finally {
          saving.current = false
        }
      })()
    }
  }

  const startNew = () => {
    if (!discard()) {
      Alert.alert('Couldn’t discard the drawing', 'Open the drawing to try again.', [{ text: 'OK', onPress: close }])
      return
    }
    if (target) setAttempt(0)
    else setInitial({ recovered: false })
  }

  return (
    <Modal
      visible
      animationType="none"
      onRequestClose={requestClose}
      onShow={() => {
        if (!draft || asked.current) return
        asked.current = true
        Alert.alert(
          'Continue drawing?',
          sameDrawingTarget(draft.target, target)
            ? 'There’s an unfinished drawing on this device. Start new deletes it.'
            : 'Your unfinished work is for a different drawing. Start new deletes it.',
          [
            { text: 'Start new', style: 'destructive', onPress: startNew },
            { text: 'Cancel', style: 'cancel', onPress: close },
            { text: 'Continue', onPress: () => setInitial({ ...draft, recovered: true }) }
          ],
          { cancelable: true, onDismiss: close }
        )
      }}
    >
      <SafeAreaView style={[s.fill, { backgroundColor: theme.colors.paper }]}>
        {initial ? (
          <WebView
            ref={web}
            source={SOURCE}
            style={[s.fill, { backgroundColor: theme.colors.paper }]}
            originWhitelist={['*']}
            onShouldStartLoadWithRequest={(request) => request.url === DRAWING_URL || request.url === 'about:blank'}
            onMessage={onMessage}
            onRenderProcessGone={() => {
              saving.current = false
              setInitial(null)
              setFailed(true)
            }}
            domStorageEnabled={false}
            allowFileAccess={false}
            allowFileAccessFromFileURLs={false}
            allowUniversalAccessFromFileURLs={false}
            setBuiltInZoomControls={false}
            overScrollMode="never"
          />
        ) : failed ? (
          <ActionPanel title="Couldn’t open the drawing" onClose={close} closeLabel="Close drawing">
            <ActionRow
              label="Retry"
              icon={RotateCcw}
              onPress={() => {
                const saved = recovery.read()
                setFailed(false)
                if (saved) setInitial({ ...saved, recovered: true })
                else if (target) setAttempt((value) => (value ?? -1) + 1)
                else setInitial({ recovered: false })
              }}
            />
            <ActionRow label="Cancel" icon={X} onPress={close} />
          </ActionPanel>
        ) : (
          <View style={s.wait}>
            <ActivityIndicator color={theme.colors.accent} />
            <Text style={{ color: theme.colors.text }}>Opening drawing…</Text>
          </View>
        )}
      </SafeAreaView>
    </Modal>
  )
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  wait: { flex: 1, alignItems: 'center', justifyContent: 'center' }
})
