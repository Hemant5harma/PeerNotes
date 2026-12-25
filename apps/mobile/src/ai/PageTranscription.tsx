import React, { useEffect, useRef, useState } from 'react'
import { AppState, StyleSheet, Text } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { ClipboardCopy, Settings, Sparkles, X } from 'lucide-react-native'
import { AiError, handwritingPrompt } from '@peernotes/shared/ai'
import { call } from '../api'
import { ActionPanel, ActionRow } from '../components/NoteActionsSheet'
import type { InkSession } from '../ink/session'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import { space, type } from '../theme/tokens'
import { runWriting, useWritingSettings, writingError, writingReady } from './settings'

type Props = {
  spaceId: string
  noteId: string
  page: { id: string; number: number }
  session: InkSession
  renderImage(data: string): Promise<string> | undefined
  onClose(): void
}

// Capture only the visible strokes on the selected sheet. Keep both the local
// snapshot and the actual saved body stable while checking access and rendering.
function snapshot({ session, page }: Props) {
  const sheet = session.book.visible[page.number - 1]
  if (!sheet || sheet.id !== page.id || sheet.strokes.size > 4096) return null
  const strokes = [...sheet.strokes.values()]
  if (strokes.reduce((total, stroke) => total + stroke.points.length, 0) > 300000) return null
  return JSON.stringify({ id: page.id, paper: sheet.paper, strokes })
}

export function PageTranscription(props: Props) {
  const { spaceId, noteId, session, onClose, page, renderImage } = props
  const { colors } = useTheme()
  const nav = useNav()
  const [settings] = useWritingSettings()
  const [original] = useState(() => snapshot(props))
  const [working, setWorking] = useState(false)
  const [result, setResult] = useState('')
  const [message, setMessage] = useState('')
  const request = useRef<AbortController | null>(null)
  const configured = settings.enabled && settings.provider === 'chatgpt' && !!settings.model
  const close = () => {
    request.current?.abort()
    onClose()
  }
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'background' && request.current) {
        request.current.abort()
        setMessage('Request cancelled while the app was in the background.')
      }
    })
    return () => {
      request.current?.abort()
      listener.remove()
    }
  }, [])

  const send = async () => {
    if (!configured || request.current || !original) return
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    setWorking(true)
    setMessage('')
    try {
      if (!(await writingReady(settings))) throw new AiError('CHATGPT_SIGN_IN')
      const checkAccess = async () => {
        if (signal.aborted) throw new AiError('CANCELLED')
        const target = { spaceId, noteId }
        const { body } = await call<{ body: string }>('notes.inkRead', target)
        const access = await call<{ allowed: boolean }>('privacy.handwriting', target).catch(() => null)
        if (!access?.allowed || !session.matchesSaved(body) || snapshot(props) !== original)
          throw new AiError('CANCELLED', 'Only saved, unchanged pages outside private notes and folders can be sent.')
        if (signal.aborted) throw new AiError('CANCELLED')
      }
      await checkAccess()
      const image = await renderImage(original)
      if (!image || signal.aborted) throw new AiError('CANCELLED')
      const response = await runWriting(settings, handwritingPrompt(image), signal, checkAccess)
      if (!signal.aborted) setResult(response)
    } catch (error) {
      if (!signal.aborted) setMessage(writingError(error))
    } finally {
      request.current = null
      setWorking(false)
    }
  }
  const label = [styles.message, { color: colors.text }]
  return (
    <ActionPanel title={'Transcribe page ' + page.number} closeLabel="Close transcription" onClose={close}>
      {!configured ? (
        <Text style={label}>Sign in with ChatGPT and choose a model that can read images in AI writing settings.</Text>
      ) : !original ? (
        <Text style={label}>This page is unavailable or too large to send.</Text>
      ) : result ? (
        <>
          <Text style={label}>Check the transcription against your original page.</Text>
          <Text selectable style={label}>
            {result}
          </Text>
          <ActionRow
            label="Copy transcription"
            icon={ClipboardCopy}
            onPress={() => {
              void Clipboard.setStringAsync(result).then(
                () => setMessage('Copied.'),
                () => setMessage('Could not copy the text.')
              )
            }}
          />
        </>
      ) : (
        <>
          <Text style={label}>
            Send a saved image of this page to OpenAI using your ChatGPT plan? It may include other people’s writing.
            The original stays unchanged.
          </Text>
          <ActionRow
            icon={Sparkles}
            label={working ? 'Transcribing…' : 'Send this page'}
            disabled={working}
            onPress={() => void send()}
          />
        </>
      )}
      {!!message && (
        <Text accessibilityLiveRegion="polite" style={label}>
          {message}
        </Text>
      )}
      {(!configured || (message && !result)) && (
        <ActionRow
          label="AI writing settings"
          icon={Settings}
          onPress={() => {
            close()
            nav.push('settings', { page: 'ai' })
          }}
        />
      )}
      <ActionRow label={result ? 'Done' : 'Cancel'} icon={X} onPress={close} />
    </ActionPanel>
  )
}

const styles = StyleSheet.create({
  message: { fontSize: type.body, paddingHorizontal: space.lg, paddingVertical: space.sm }
})
