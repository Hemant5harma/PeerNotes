// First run: create an account, save the recovery
// phrase, or bring this device into an account you already have (code, phrase or
// recovery file). The phrase and the file password are only held in this
// component's state and are cleared on unmount.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View
} from 'react-native'
import * as DocumentPicker from 'expo-document-picker'
import { File } from 'expo-file-system'
import { Camera, ChevronRight, FileDown, Keyboard, KeyRound } from 'lucide-react-native'

import { call, ApiError } from '../api'
import { defaultDeviceName, markOnboarded, useAccountStatus } from '../account'
import { PhraseInput, completeWords, emptyWords } from '../account/phrase'
import { Body, Button, Header, Notice, Screen, Title } from '../account/ui'
import { useBlockScreenCapture } from '../account/deviceAuth'
import { canWrite } from '../canWrite'
import { userMessage } from '../labels'
import { useBackHandler, useNav } from '../nav'
import { createNewNote } from '../newNote'
import { useTheme } from '../theme'
import type { Space } from '../types'
import { RecoveryWords } from './RecoveryPhrase'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type Step = 'welcome' | 'create' | 'next' | 'phrase' | 'verify' | 'existing' | 'enterPhrase' | 'enterFile' | 'waiting'

type Props = { step?: Step }

const WAIT_NOTICE_MS = 30000

export default function Onboarding(props: Props) {
  const nav = useNav()
  const theme = useTheme()

  const [step, setStep] = useState<Step>(props.step ?? 'welcome')
  const [name, setName] = useState('')
  const [deviceName, setDeviceName] = useState(defaultDeviceName(''))
  const deviceTouched = useRef(false)
  const openingFirstNote = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [errorIndex, setErrorIndex] = useState<number | null>(null)
  const [shown, setShown] = useState<string[]>([])
  const [typed, setTyped] = useState<string[]>(emptyWords)
  // Restore from a recovery file: the picked file's text and its password.
  const [fileText, setFileText] = useState('')
  const [fileName, setFileName] = useState('')
  const [filePassword, setFilePassword] = useState('')
  const [longWait, setLongWait] = useState(false)
  const [keepWaiting, setKeepWaiting] = useState(false)

  // Screenshots and the recents preview are blocked while words are on screen.
  useBlockScreenCapture(step === 'phrase' || step === 'verify')

  // Never keep the phrase around after leaving this screen.
  useEffect(
    () => () => {
      setShown([])
      setTyped(emptyWords())
      setFilePassword('')
      setFileText('')
    },
    []
  )

  useBackHandler(
    useCallback(() => {
      if (busy) return true
      switch (step) {
        case 'create':
        case 'existing':
          setStep('welcome')
          break
        case 'enterPhrase':
          setTyped(emptyWords())
          setStep('existing')
          break
        case 'enterFile':
          setFilePassword('')
          setFileText('')
          setFileName('')
          setStep('existing')
          break
        case 'phrase':
          setShown([])
          setTyped(emptyWords())
          setStep('next')
          break
        case 'verify':
          setStep('phrase')
          break
        default:
          break
      }
      setError('')
      setErrorIndex(null)
      return true
    }, [busy, step])
  )

  // Come back to "I already use PeerNotes" (not the welcome step) after Back.
  const openRoute = (name: string) => {
    nav.replace('onboarding', { step: 'existing' })
    nav.push(name)
  }

  const goHome = useCallback(() => {
    nav.reset('home')
  }, [nav])

  const onName = (text: string) => {
    setName(text)
    if (!deviceTouched.current) setDeviceName(defaultDeviceName(text))
  }

  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.code === 'INVALID_PHRASE') {
      const idx = e.details?.wordIndex
      setErrorIndex(typeof idx === 'number' ? idx : null)
      setError(typeof idx === 'number' ? `Word ${idx + 1} isn't right. Check it and try again.` : e.message)
    } else {
      setError(userMessage(e))
    }
  }

  // ---- create ------------------------------------------------------------
  const createAccount = async () => {
    const trimmed = name.trim()
    if (trimmed === '' || busy) return
    setBusy(true)
    setError('')
    try {
      await call('account.profile.set', {
        displayName: trimmed,
        deviceName: deviceName.trim() || defaultDeviceName(trimmed)
      })
      await markOnboarded()
      setStep('next')
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const showPhrase = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const res = await call<{ words: string[] }>('account.createPhrase', { confirm: true })
      setShown(res.words)
      setStep('phrase')
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const openFirstNote = async () => {
    if (busy || openingFirstNote.current) return
    openingFirstNote.current = true
    setBusy(true)
    let target: Awaited<ReturnType<typeof createNewNote>>
    try {
      const spaces = await call<Space[]>('spaces.list', {})
      const personal = spaces.find((space) => space.kind === 'personal' && canWrite(space))
      if (!personal) return
      target = await createNewNote(personal.spaceId, null, 'note')
    } catch {
      return
    } finally {
      await nav.reset('home')
    }
    await nav.push('editor', target)
  }

  const checkPhrase = async () => {
    const words = completeWords(typed)
    if (words === null || busy) return
    setBusy(true)
    setError('')
    setErrorIndex(null)
    try {
      const res = await call<{ ok: boolean }>('account.verifyPhrase', { words })
      if (res.ok) {
        setShown([])
        setTyped(emptyWords())
        goHome()
      } else {
        setError("Those words don't match your recovery phrase. Check them against the list.")
      }
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  // ---- restore from the phrase ---------------------------------------------
  const restore = async () => {
    const words = completeWords(typed)
    if (words === null || busy) return
    setBusy(true)
    setError('')
    setErrorIndex(null)
    try {
      await call('account.restore', { words, deviceName: deviceName.trim() || defaultDeviceName('') })
      await refresh()
      setTyped(emptyWords())
      setLongWait(false)
      setKeepWaiting(false)
      setStep('waiting')
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  // ---- restore from a recovery file ------------------------------------------
  const pickFile = async () => {
    setError('')
    const result = await DocumentPicker.getDocumentAsync({ multiple: false, copyToCacheDirectory: true })
    if (result.canceled || !result.assets || result.assets.length === 0) return
    const asset = result.assets[0]
    const copy = new File(asset.uri)
    try {
      if (typeof asset.size === 'number' && asset.size > 16384) throw new Error('too big')
      const text = await copy.text()
      const parsed = JSON.parse(text) as { kind?: string }
      if (!parsed || parsed.kind !== 'peernotes-recovery') throw new Error('not a recovery file')
      setFileText(text)
      setFileName(asset.name || 'Recovery file')
    } catch {
      setFileText('')
      setFileName('')
      setError('That is not a PeerNotes recovery file.')
    } finally {
      try {
        copy.delete()
      } catch {
        /* the picker's cache copy may already be gone */
      }
    }
  }

  const restoreFromFile = async () => {
    if (busy || fileText === '' || filePassword === '') return
    setBusy(true)
    setError('')
    try {
      await call('account.restore', {
        file: fileText,
        password: filePassword,
        deviceName: deviceName.trim() || defaultDeviceName('')
      })
      await refresh()
      setFilePassword('')
      setFileText('')
      setLongWait(false)
      setKeepWaiting(false)
      setStep('waiting')
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  // ---- waiting for another device ------------------------------------------------
  const { status, refresh } = useAccountStatus(1500)
  useEffect(() => {
    if (step === 'waiting' && !busy && status?.account.state === 'ready') {
      void markOnboarded().then(goHome)
    }
  }, [step, status, busy, goHome])

  useEffect(() => {
    if (step !== 'waiting') return
    const timer = setTimeout(() => {
      setLongWait(true)
    }, WAIT_NOTICE_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [step])

  const cancelRestore = async (next: Step) => {
    setBusy(true)
    setError('')
    try {
      await call('account.restore.cancel', {})
      setTyped(emptyWords())
      setStep(next)
      setLongWait(false)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  // ---- views -----------------------------------------------------------------
  const inputStyle = [
    s.input,
    { backgroundColor: theme.colors.inputBg, borderColor: theme.colors.borderStrong, color: theme.colors.text }
  ]

  const deviceField = (
    <>
      <Text style={[s.label, { color: theme.colors.textMuted }]}>Name this device</Text>
      <TextInput
        style={inputStyle}
        value={deviceName}
        onChangeText={(t) => {
          deviceTouched.current = true
          setDeviceName(t)
        }}
        placeholder="Alex's Phone"
        placeholderTextColor={theme.colors.textHint}
        autoCapitalize="words"
        maxLength={60}
        accessibilityLabel="Device name"
      />
    </>
  )

  let title = 'Welcome'
  let back: (() => void) | undefined
  let content: React.ReactNode = null

  if (step === 'welcome') {
    content = (
      <View style={s.welcome}>
        <View style={s.welcomeIntro}>
          <Title>PeerNotes</Title>
          <Text style={[s.subtitle, { color: theme.colors.text }]}>Notes that stay yours</Text>
          <Text style={[s.secondary, { color: theme.colors.textMuted }]}>
            Your notes sync directly, end-to-end encrypted.
          </Text>
        </View>
        <View style={s.welcomeActions}>
          <Button label="Start fresh" onPress={() => setStep('create')} />
          <Button kind="link" label="I already use PeerNotes" onPress={() => setStep('existing')} />
        </View>
      </View>
    )
  } else if (step === 'create') {
    title = 'Start fresh'
    back = () => {
      setStep('welcome')
    }
    content = (
      <View style={s.stack}>
        <Text style={[s.label, { color: theme.colors.textMuted }]}>Your name</Text>
        <TextInput
          style={inputStyle}
          value={name}
          onChangeText={onName}
          placeholder="Alex"
          placeholderTextColor={theme.colors.textHint}
          autoCapitalize="words"
          autoFocus
          maxLength={60}
          returnKeyType="next"
          accessibilityLabel="Your name"
        />
        {deviceField}
        <Body>Other people see your name when you share a space. Device names help you tell your devices apart.</Body>
        {error !== '' ? <Notice tone="danger" text={error} /> : null}
        <Button
          label="Continue"
          onPress={() => {
            void createAccount()
          }}
          disabled={name.trim() === ''}
          busy={busy}
        />
      </View>
    )
  } else if (step === 'next') {
    title = 'You’re ready to write'
    content = (
      <View style={s.stack}>
        <Body>
          Without your recovery phrase, losing this phone could lock you out of your account. Save it now, or later in
          Settings.
        </Body>
        {error !== '' ? <Notice tone="danger" text={error} /> : null}
        <Button
          label="Write my first note"
          onPress={() => void openFirstNote()}
          disabled={busy}
          busy={busy && openingFirstNote.current}
        />
        <Button
          kind="secondary"
          label="Save recovery phrase now"
          onPress={() => void showPhrase()}
          disabled={busy}
          busy={busy && !openingFirstNote.current}
        />
      </View>
    )
  } else if (step === 'phrase') {
    title = 'Recovery phrase'
    back = () => {
      setShown([])
      setTyped(emptyWords())
      setStep('next')
    }
    content = (
      <View style={s.stack}>
        <RecoveryWords words={shown} />
        <Button
          label="I've written it down"
          onPress={() => {
            setTyped(emptyWords())
            setStep('verify')
          }}
        />
      </View>
    )
  } else if (step === 'verify') {
    title = 'Recovery phrase'
    back = () => {
      setStep('phrase')
    }
    content = (
      <View style={s.stack}>
        <Title>Check your phrase</Title>
        <Body>
          Type the 24 words back to be sure you wrote them down correctly. You can paste them all into any box.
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
            void checkPhrase()
          }}
          disabled={completeWords(typed) === null}
          busy={busy}
        />
        <Button
          kind="link"
          label="Show the words again"
          onPress={() => {
            setStep('phrase')
          }}
        />
      </View>
    )
  } else if (step === 'existing') {
    title = 'I already use PeerNotes'
    back = () => {
      setStep('welcome')
    }
    content = (
      <View>
        <Text style={[s.existingIntro, s.secondary, { color: theme.colors.textMuted }]}>
          Link this device or restore your account.
        </Text>
        <RestoreRow icon={Camera} label="Scan QR code" onPress={() => openRoute('scanQr')} />
        <RestoreRow icon={Keyboard} label="Enter 8-digit code" onPress={() => openRoute('join')} />
        <RestoreRow
          icon={KeyRound}
          label="Enter recovery phrase"
          onPress={() => {
            setTyped(emptyWords())
            setError('')
            setStep('enterPhrase')
          }}
        />
        <RestoreRow
          icon={FileDown}
          label="Restore from recovery file"
          onPress={() => {
            setFilePassword('')
            setFileText('')
            setFileName('')
            setError('')
            setStep('enterFile')
          }}
        />
        <Text style={[s.existingIntro, s.secondary, { color: theme.colors.textMuted }]}>
          On your other device open Settings → Your account &amp; devices → Add a device.
        </Text>
      </View>
    )
  } else if (step === 'enterPhrase') {
    title = 'Enter recovery phrase'
    back = () => {
      setTyped(emptyWords())
      setError('')
      setErrorIndex(null)
      setStep('existing')
    }
    content = (
      <View style={s.stack}>
        <Body>Type your 24 words in order. Pasting all of them into any box fills every box.</Body>
        {deviceField}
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
        <Body>Your notes download from your other devices, so one of them needs to have PeerNotes open.</Body>
        <Button
          label="Restore"
          onPress={() => {
            void restore()
          }}
          disabled={completeWords(typed) === null}
          busy={busy}
        />
      </View>
    )
  } else if (step === 'enterFile') {
    title = 'Restore from recovery file'
    back = () => {
      setFilePassword('')
      setFileText('')
      setFileName('')
      setError('')
      setStep('existing')
    }
    content = (
      <View style={s.stack}>
        <Body>Choose the recovery file you saved and type its password.</Body>
        <Button
          kind="secondary"
          label={fileName === '' ? 'Choose file' : 'Choose another file'}
          onPress={() => {
            void pickFile()
          }}
          disabled={busy}
        />
        {fileName !== '' ? <Body muted={false}>{fileName}</Body> : null}
        <Text style={[s.label, { color: theme.colors.textMuted }]}>Password</Text>
        <TextInput
          style={inputStyle}
          value={filePassword}
          onChangeText={setFilePassword}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          editable={fileName !== '' && !busy}
          accessibilityLabel="Recovery file password"
        />
        {deviceField}
        {error !== '' ? <Notice tone="danger" text={error} /> : null}
        <Body>Your notes download from your other devices, so one of them needs to have PeerNotes open.</Body>
        <Button
          label="Restore"
          onPress={() => {
            void restoreFromFile()
          }}
          disabled={fileText === '' || filePassword === ''}
          busy={busy}
        />
      </View>
    )
  } else {
    title = 'Your account'
    content = (
      <View style={[s.stack, s.center]}>
        {status?.account.state !== 'interrupted' ? (
          <ActivityIndicator size="large" color={theme.colors.primary} />
        ) : null}
        <Title>
          {status?.account.state === 'restoring'
            ? 'Downloading your notes…'
            : status?.account.state === 'interrupted'
              ? 'Restore interrupted'
              : 'Looking for your other devices…'}
        </Title>
        {error !== '' ? <Notice tone="danger" text={error} /> : null}
        {status?.account.state === 'interrupted' ? (
          <>
            <Body>The restore was interrupted. Enter your recovery phrase again.</Body>
            <Button
              label="Enter recovery phrase again"
              onPress={() => {
                void cancelRestore('enterPhrase')
              }}
              busy={busy}
            />
          </>
        ) : status?.account.state === 'restoring' ? (
          <Body>Keep PeerNotes open while your notes download.</Body>
        ) : longWait ? (
          <>
            <Notice
              tone="info"
              text="None of your devices are online. Your notes will download when one of them opens PeerNotes."
            />
            {!keepWaiting ? (
              <Button
                style={s.fill}
                label="Keep waiting"
                onPress={() => {
                  setKeepWaiting(true)
                }}
              />
            ) : null}
            <Button
              style={s.fill}
              kind="secondary"
              label="Start fresh on this device"
              onPress={() => {
                void cancelRestore('welcome')
              }}
              busy={busy}
            />
          </>
        ) : (
          <Body>Open PeerNotes on one of your other devices so this one can copy your notes.</Body>
        )}
      </View>
    )
  }

  return (
    <Screen>
      {step !== 'welcome' ? <Header title={title} onBack={back} /> : null}
      <KeyboardAvoidingView style={s.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          style={s.flex}
          contentContainerStyle={[
            s.content,
            step === 'welcome' && s.welcomeContent,
            step === 'existing' && s.listContent
          ]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          {content}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  )
}

function RestoreRow({ icon: Icon, label, onPress }: { icon: typeof Camera; label: string; onPress: () => void }) {
  const { colors } = useTheme()
  return (
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={s.row}>
      <Icon size={20} strokeWidth={1.75} color={colors.textMuted} />
      <Text style={[s.rowLabel, { color: colors.text }]}>{label}</Text>
      <ChevronRight size={20} strokeWidth={1.75} color={colors.textMuted} />
    </TouchableOpacity>
  )
}

const s = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingHorizontal: spacing.lg, paddingVertical: spacing.xl, flexGrow: 1 },
  welcomeContent: { paddingTop: spacing.xxxl },
  welcome: { flex: 1, justifyContent: 'space-between', gap: spacing.xl },
  welcomeIntro: { gap: spacing.xs },
  welcomeActions: { gap: spacing.sm },
  subtitle: { fontSize: textSize.title, fontWeight: textWeight.semibold, lineHeight: 28 },
  secondary: { fontSize: textSize.ui, lineHeight: 20 },
  listContent: { paddingHorizontal: 0 },
  existingIntro: { paddingHorizontal: spacing.lg, marginBottom: spacing.sm },
  row: { minHeight: 48, flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.lg, gap: spacing.md },
  rowLabel: { flex: 1, fontSize: textSize.body, lineHeight: 22 },
  stack: { gap: 16 },
  center: { alignItems: 'center', justifyContent: 'center', paddingTop: 48 },
  fill: { alignSelf: 'stretch' },
  label: { fontSize: textSize.ui, marginBottom: -spacing.md },
  input: {
    minHeight: 50,
    borderWidth: 1,
    borderRadius: corner.control,
    paddingHorizontal: spacing.md,
    fontSize: textSize.body
  }
})
