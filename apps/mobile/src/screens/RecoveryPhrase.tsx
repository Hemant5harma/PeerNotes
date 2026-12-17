// View the recovery phrase. The words are asked for
// only after an explicit warning, live in component state only, are hidden again
// when the app goes to the background, and are cleared on unmount. They are never
// copied to the clipboard, logged or stored. Device authentication (biometrics or
// PIN) is required first, and screenshots / the recents preview are blocked while
// the words are on screen.
//
// The same screen creates a password-protected recovery file: device unlock first, then the password
// twice; the engine encrypts, the file goes to the share sheet from the cache and
// is deleted afterwards.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { Shield } from 'lucide-react-native'
import * as Sharing from 'expo-sharing'
import { File, Paths } from 'expo-file-system'
import { recoveryFileName, recoveryPasswordProblem, RECOVERY_FILE_WARNING } from '@peernotes/shared/recovery-file'

import { call, ApiError } from '../api'
import { useAccountStatus } from '../account'
import { PhraseInput, completeWords, emptyWords } from '../account/phrase'
import { Body, Button, Header, Notice, Screen, Title } from '../account/ui'
import { requireDeviceAuth, useBlockScreenCapture } from '../account/deviceAuth'
import { userMessage } from '../labels'
import { useBackHandler, useNav } from '../nav'
import { useTheme } from '../theme'
import { NO_ACCOUNT_KEY_TEXT } from '@peernotes/shared/device-keys'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type Step = 'warn' | 'show' | 'verify' | 'done' | 'filePassword' | 'fileDone'
const NOTES_RECOVERY = 'To get your notes back, you also need another device or your own server that still has them.'

export default function RecoveryPhrase() {
  const nav = useNav()
  const { status, refresh } = useAccountStatus()
  const theme = useTheme()

  const [step, setStep] = useState<Step>('warn')
  const [words, setWords] = useState<string[]>([])
  const [typed, setTyped] = useState<string[]>(emptyWords)
  const [errorIndex, setErrorIndex] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const alive = useRef(true)
  const showing = useRef(false)
  const visibility = useRef(0)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useBlockScreenCapture(step === 'show' || step === 'verify')

  const hide = useCallback(() => {
    visibility.current++
    setWords([])
    setTyped(emptyWords())
    setPassword('')
    setConfirm('')
    setErrorIndex(null)
    setStep((s) => (s === 'done' || s === 'fileDone' ? s : 'warn'))
  }, [])

  // Hide the words as soon as the app leaves the foreground.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') hide()
    })
    return () => {
      sub.remove()
    }
  }, [hide])

  useBackHandler(
    useCallback(() => {
      if (step === 'verify') {
        setStep('show')
        return true
      }
      if (step === 'filePassword') {
        setPassword('')
        setConfirm('')
        setStep('warn')
        return true
      }
      return false
    }, [step])
  )

  const show = async () => {
    if (showing.current) return
    showing.current = true
    setBusy(true)
    setError('')
    try {
      const auth = await requireDeviceAuth('Show recovery phrase')
      if (auth !== 'ok' || !alive.current) return
      const visibleAt = visibility.current
      const res = await call<{ words: string[] }>('account.showPhrase', { confirm: true })
      if (!alive.current || AppState.currentState !== 'active' || visibleAt !== visibility.current) return
      setWords(res.words)
      setStep('show')
    } catch (e) {
      setError(userMessage(e))
    } finally {
      showing.current = false
      setBusy(false)
    }
  }

  const startFile = async () => {
    if (showing.current) return
    showing.current = true
    setBusy(true)
    setError('')
    try {
      const auth = await requireDeviceAuth('Create recovery file')
      if (auth !== 'ok' || !alive.current) return
      setPassword('')
      setConfirm('')
      setStep('filePassword')
    } finally {
      showing.current = false
      setBusy(false)
    }
  }

  const createFile = async () => {
    if (busy || recoveryPasswordProblem(password, confirm) !== null) return
    setBusy(true)
    setError('')
    let file: File | null = null
    try {
      const res = await call<{ file: unknown }>('account.recoveryFile.create', { password })
      setPassword('')
      setConfirm('')
      file = new File(Paths.cache, recoveryFileName())
      await file.write(JSON.stringify(res.file, null, 2))
      await Sharing.shareAsync(file.uri, { mimeType: 'application/json', dialogTitle: 'Save your recovery file' })
      if (alive.current) {
        setStep('fileDone')
        void refresh()
      }
    } catch (e) {
      setError(userMessage(e))
    } finally {
      if (file) {
        try {
          file.delete()
        } catch {
          /* already gone */
        }
      }
      setBusy(false)
    }
  }

  const check = async () => {
    const typedWords = completeWords(typed)
    if (typedWords === null || busy) return
    setBusy(true)
    setError('')
    setErrorIndex(null)
    try {
      const res = await call<{ ok: boolean }>('account.verifyPhrase', { words: typedWords })
      if (res.ok) {
        setWords([])
        setTyped(emptyWords())
        setStep('done')
        void refresh()
      } else {
        setError("Those words don't match your recovery phrase. Check them against the list.")
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'INVALID_PHRASE') {
        const idx = e.details?.wordIndex
        setErrorIndex(typeof idx === 'number' ? idx : null)
        setError(typeof idx === 'number' ? `Word ${idx + 1} isn't right. Check it and try again.` : e.message)
      } else {
        setError(userMessage(e))
      }
    } finally {
      setBusy(false)
    }
  }

  const back = () => {
    if (step === 'verify') setStep('show')
    else if (step === 'filePassword') {
      setPassword('')
      setConfirm('')
      setStep('warn')
    } else nav.pop()
  }

  return (
    <Screen>
      <Header title="Recovery phrase" onBack={back} />
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        {step === 'warn' && status?.hasAccountKey === false ? (
          <>
            <Notice tone="info" text={NO_ACCOUNT_KEY_TEXT} />
            <Button
              kind="secondary"
              label="Back"
              onPress={() => {
                nav.pop()
              }}
            />
          </>
        ) : step === 'warn' ? (
          <>
            <Title>Before you look</Title>
            <Notice
              tone="warning"
              text="Don't share this. Anyone with these words can read and change all your notes."
            />
            <Body>
              Make sure nobody is looking at your screen. The words are hidden again when you leave this screen.
            </Body>
            {error !== '' ? <Notice tone="danger" text={error} /> : null}
            <Button
              label="Show my recovery phrase"
              onPress={() => {
                void show()
              }}
              busy={busy}
            />
            <Button
              kind="secondary"
              label="Create recovery file instead"
              onPress={() => {
                void startFile()
              }}
              busy={busy}
            />
            <Button
              kind="secondary"
              label="Cancel"
              onPress={() => {
                nav.pop()
              }}
            />
          </>
        ) : null}

        {step === 'filePassword' ? (
          <>
            <Title>Create recovery file</Title>
            <Body>This file and its password recover your account. {NOTES_RECOVERY}</Body>
            <Notice tone="warning" text={RECOVERY_FILE_WARNING} />
            <Text style={[s.label, { color: theme.colors.textMuted }]}>Password</Text>
            <TextInput
              style={[
                s.input,
                {
                  backgroundColor: theme.colors.inputBg,
                  borderColor: theme.colors.borderStrong,
                  color: theme.colors.text
                }
              ]}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="Recovery file password"
            />
            <Text style={[s.label, { color: theme.colors.textMuted }]}>Type it again</Text>
            <TextInput
              style={[
                s.input,
                {
                  backgroundColor: theme.colors.inputBg,
                  borderColor: theme.colors.borderStrong,
                  color: theme.colors.text
                }
              ]}
              value={confirm}
              onChangeText={setConfirm}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="Type the password again"
            />
            {(password !== '' || confirm !== '') && recoveryPasswordProblem(password, confirm) !== null ? (
              <Body>{recoveryPasswordProblem(password, confirm)}</Body>
            ) : null}
            {error !== '' ? <Notice tone="danger" text={error} /> : null}
            <Button
              label="Create and share file"
              onPress={() => {
                void createFile()
              }}
              disabled={recoveryPasswordProblem(password, confirm) !== null}
              busy={busy}
            />
          </>
        ) : null}

        {step === 'fileDone' ? (
          <>
            <Notice tone="success" text="Recovery file created. Keep the file and its password in different places." />
            <Button
              label="Done"
              onPress={() => {
                nav.pop()
              }}
            />
          </>
        ) : null}

        {step === 'show' ? (
          <>
            <RecoveryWords words={words} />
            {status?.phraseSaved === false ? (
              <Button
                label="I've written it down"
                onPress={() => {
                  setTyped(emptyWords())
                  setStep('verify')
                }}
              />
            ) : null}
            <Button
              kind="link"
              label="Done"
              onPress={() => {
                nav.pop()
              }}
            />
          </>
        ) : null}

        {step === 'verify' ? (
          <>
            <Title>Check your phrase</Title>
            <Body>
              Type the 24 words back to check you wrote them down correctly. You can paste them all into any box.
            </Body>
            <PhraseInput
              words={typed}
              onChange={(w) => {
                setTyped(w)
                setErrorIndex(null)
                setError('')
              }}
              errorIndex={errorIndex}
            />
            {error !== '' ? <Notice tone="danger" text={error} /> : null}
            <Button
              label="Check phrase"
              onPress={() => {
                void check()
              }}
              disabled={completeWords(typed) === null}
              busy={busy}
            />
            <Button
              kind="link"
              label="Show the words again"
              onPress={() => {
                setStep('show')
              }}
            />
          </>
        ) : null}

        {step === 'done' ? (
          <>
            <Notice
              tone="success"
              text={`Recovery phrase saved. These words recover your account. ${NOTES_RECOVERY}`}
            />
            <Button
              label="Done"
              onPress={() => {
                nav.pop()
              }}
            />
          </>
        ) : null}
      </ScrollView>
    </Screen>
  )
}

const s = StyleSheet.create({
  content: { paddingHorizontal: spacing.lg, paddingVertical: spacing.xl, gap: spacing.lg },
  label: { fontSize: textSize.ui, fontWeight: textWeight.semibold },
  input: {
    minHeight: 50,
    borderWidth: 1,
    borderRadius: corner.control,
    paddingHorizontal: spacing.md,
    fontSize: textSize.body
  }
})

export function RecoveryWords({ words }: { words: string[] }) {
  const { colors } = useTheme()
  const surface = { backgroundColor: colors.paper2, borderColor: colors.border }

  return (
    <View style={wordStyles.stack}>
      <View style={wordStyles.intro}>
        <Title>Save your recovery phrase</Title>
        <Text style={[wordStyles.secondary, { color: colors.textMuted }]}>
          Write down all 24 words in order and keep them somewhere private.
        </Text>
      </View>
      <View style={[wordStyles.notice, surface]}>
        <Shield size={20} strokeWidth={1.75} color={colors.textMuted} />
        <Text style={[wordStyles.secondary, wordStyles.copy, { color: colors.textMuted }]}>
          Screen capture is blocked in the app. Anyone with these words can open your account.
        </Text>
      </View>
      <View style={[wordStyles.grid, surface]}>
        {words.map((word, index) => (
          <View key={index} accessible accessibilityLabel={'Word ' + (index + 1) + ': ' + word} style={wordStyles.cell}>
            <Text selectable={false} style={[wordStyles.number, { color: colors.textMuted }]}>
              {String(index + 1).padStart(2, '0')}
            </Text>
            <Text selectable={false} style={[wordStyles.word, { color: colors.text }]}>
              {word}
            </Text>
          </View>
        ))}
      </View>
    </View>
  )
}

const wordStyles = StyleSheet.create({
  stack: { gap: spacing.lg },
  intro: { gap: spacing.xs },
  secondary: { fontSize: textSize.ui, lineHeight: 20 },
  copy: { flex: 1 },
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    padding: spacing.md,
    borderWidth: 1,
    borderRadius: corner.card
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    borderWidth: 1,
    borderRadius: corner.card,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm
  },
  cell: { flexBasis: '50%', minHeight: 28, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  number: { minWidth: 24, fontSize: textSize.small, lineHeight: 16, fontVariant: ['tabular-nums'] },
  word: { flexShrink: 1, fontSize: textSize.body, lineHeight: 22 }
})
