import React, { useEffect, useRef, useState } from 'react'
import { StyleSheet, Switch, Text, TextInput, View } from 'react-native'
import { aiProviders, connectionStatus, type AiProvider } from '@peernotes/shared/ai'
import { SettingsHeading, SettingsRow } from '../screens/AccountSection'
import { useTheme } from '../theme'
import { radii, space, type } from '../theme/tokens'
import {
  keyStatus,
  providerAddress,
  removeKey,
  saveKey,
  testWriting,
  usesAddress,
  useWritingSettings,
  writingError
} from './settings'

const providers = Object.keys(aiProviders) as AiProvider[]

export function AiSettings() {
  const { colors } = useTheme()
  const [settings, setSettings] = useWritingSettings()
  const [keyState, setKeyState] = useState<Awaited<ReturnType<typeof keyStatus>> | null>(null)
  const [editingKey, setEditingKey] = useState(false)
  const [editingAddress, setEditingAddress] = useState(false)
  const [address, setAddress] = useState('')
  const [model, setModel] = useState<string | null>(null)
  const [picker, setPicker] = useState<'provider' | 'model' | null>(null)
  const [models, setModels] = useState<string[]>([])
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [keyBusy, setKeyBusy] = useState(false)
  const [removeFailed, setRemoveFailed] = useState(false)
  const inputKey = useRef('')
  const testing = useRef<AbortController | null>(null)
  const { enabled, provider, address: savedAddress } = settings

  useEffect(() => {
    let active = true
    setKeyState(null)
    void keyStatus({ enabled, provider, address: savedAddress, model: '' }).then((state) => {
      if (active) setKeyState(state)
    })
    return () => {
      active = false
    }
  }, [enabled, provider, savedAddress])

  useEffect(() => () => testing.current?.abort(), [])

  const stopTest = () => {
    testing.current?.abort()
    testing.current = null
    setBusy(false)
  }
  const resetFeedback = () => {
    stopTest()
    setStatus('')
    setModels([])
    setPicker(null)
  }
  const closeKey = () => {
    inputKey.current = ''
    setEditingKey(false)
  }
  const pickProvider = (next: AiProvider) => {
    resetFeedback()
    closeKey()
    setEditingAddress(false)
    setModel(null)
    if (next !== provider) void setSettings({ enabled, provider: next, address: '', model: '' })
  }
  const saveAddress = () => {
    try {
      const next = providerAddress({ ...settings, address })
      resetFeedback()
      setEditingAddress(false)
      if (next !== savedAddress) {
        setModel(null)
        void setSettings({ ...settings, address: next, model: '' })
      }
    } catch (error) {
      setStatus(writingError(error))
    }
  }
  const test = async () => {
    if (testing.current || !enabled) return
    const controller = new AbortController()
    testing.current = controller
    setBusy(true)
    setStatus('Testing connection…')
    try {
      const next = { ...settings, model: model?.trim() ?? settings.model }
      if (next.model !== settings.model) await setSettings(next)
      const result = await testWriting(next, controller.signal)
      if (controller.signal.aborted) return
      setModels(result.models)
      setStatus(connectionStatus(next.provider))
      if (!next.model && result.suggestedModel) {
        await setSettings({ ...settings, model: result.suggestedModel })
      }
    } catch (error) {
      if (!controller.signal.aborted) setStatus(writingError(error))
    } finally {
      if (testing.current === controller) {
        testing.current = null
        setBusy(false)
      }
    }
  }
  const inputStyle = [styles.input, { color: colors.text, borderColor: colors.borderStrong }]

  return (
    <>
      <View style={styles.toggleRow}>
        <Text style={[styles.label, { color: colors.text }]}>Turn on AI writing</Text>
        <Switch
          accessibilityLabel="Turn on AI writing"
          value={enabled}
          trackColor={{ false: colors.borderStrong, true: colors.accent }}
          disabled={keyBusy}
          onValueChange={(next) => {
            resetFeedback()
            closeKey()
            setEditingAddress(false)
            setModel(null)
            void setSettings({ ...settings, enabled: next })
          }}
        />
      </View>
      <Text style={[styles.message, { color: colors.textMuted }]}>
        The text you choose is sent to your provider. Your provider may charge for writing help or a connection test.
      </Text>
      {enabled && (
        <>
          <SettingsHeading>Connection</SettingsHeading>
          <SettingsRow
            label="Provider"
            value={aiProviders[provider].label}
            onPress={keyBusy ? undefined : () => setPicker(picker === 'provider' ? null : 'provider')}
          />
          {picker === 'provider' &&
            providers.map((item) => (
              <SettingsRow
                key={item}
                label={aiProviders[item].label}
                highlighted={provider === item}
                onPress={keyBusy ? undefined : () => pickProvider(item)}
              />
            ))}
          {usesAddress(provider) && (
            <>
              <SettingsRow
                label="Address"
                detail={
                  savedAddress ||
                  (provider === 'ollama' ? 'Ollama over HTTP is not supported on Android.' : 'Enter an HTTPS address.')
                }
                onPress={
                  keyBusy || editingKey
                    ? undefined
                    : () => {
                        resetFeedback()
                        setAddress(savedAddress)
                        setEditingAddress(true)
                      }
                }
              />
              {editingAddress && (
                <>
                  <TextInput
                    accessibilityLabel="Provider address"
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    placeholder="https://"
                    placeholderTextColor={colors.textHint}
                    returnKeyType="done"
                    style={inputStyle}
                    value={address}
                    onChangeText={setAddress}
                    onSubmitEditing={saveAddress}
                  />
                  <SettingsRow label="Save address" action="Save" onPress={saveAddress} />
                  <SettingsRow
                    label="Cancel address change"
                    onPress={() => {
                      setEditingAddress(false)
                      setStatus('')
                    }}
                  />
                </>
              )}
            </>
          )}
          {provider !== 'ollama' && (
            <>
              <SettingsRow
                label="API key"
                detail={
                  keyState?.saved
                    ? 'Saved on this device'
                    : keyState?.available === false
                      ? 'Secure storage is unavailable. Keys stay in memory until you close the app.'
                      : 'No key saved for this provider'
                }
                action={keyState?.present ? 'Replace' : 'Add'}
                onPress={
                  keyBusy || editingKey || editingAddress
                    ? undefined
                    : () => {
                        resetFeedback()
                        setEditingKey(true)
                      }
                }
              />
              {editingKey && (
                <>
                  <TextInput
                    accessibilityLabel="New API key"
                    secureTextEntry
                    autoCapitalize="none"
                    autoComplete="off"
                    importantForAutofill="no"
                    autoCorrect={false}
                    style={inputStyle}
                    onChangeText={(text) => {
                      inputKey.current = text
                    }}
                  />
                  <SettingsRow
                    label="Save key"
                    action="Save"
                    onPress={() => {
                      try {
                        providerAddress(settings)
                      } catch (error) {
                        setStatus(writingError(error))
                        return
                      }
                      if (!inputKey.current.trim()) return
                      setKeyBusy(true)
                      const saving = saveKey(settings, inputKey.current)
                      closeKey()
                      void saving.then(async () => {
                        setKeyState(await keyStatus(settings))
                        setKeyBusy(false)
                      })
                    }}
                  />
                  <SettingsRow label="Cancel key change" onPress={closeKey} />
                </>
              )}
              {(keyState?.present || removeFailed) && !editingKey && (
                <SettingsRow
                  label="Remove key"
                  action="Remove"
                  onPress={
                    keyBusy
                      ? undefined
                      : () => {
                          resetFeedback()
                          setKeyBusy(true)
                          void removeKey().then(async (removed) => {
                            setKeyState(await keyStatus(settings))
                            setRemoveFailed(!removed)
                            if (!removed) setStatus('Could not remove the saved key. Try again.')
                            setKeyBusy(false)
                          })
                        }
                  }
                />
              )}
            </>
          )}
          <SettingsHeading>Model</SettingsHeading>
          <TextInput
            accessibilityLabel="Model ID"
            autoCapitalize="none"
            autoCorrect={false}
            style={inputStyle}
            value={model ?? settings.model}
            onChangeText={setModel}
            onEndEditing={({ nativeEvent }) => {
              if (model === null) return
              setModel(null)
              const next = nativeEvent.text.trim()
              if (next !== settings.model) void setSettings({ ...settings, model: next })
            }}
          />
          {models.length > 0 && (
            <SettingsRow label="Choose a model" onPress={() => setPicker(picker === 'model' ? null : 'model')} />
          )}
          {picker === 'model' &&
            models.map((item) => (
              <SettingsRow
                key={item}
                label={item}
                highlighted={settings.model === item}
                onPress={() => {
                  setModel(null)
                  setPicker(null)
                  void setSettings({ ...settings, model: item })
                }}
              />
            ))}
          <SettingsRow
            label={busy ? 'Cancel test' : 'Test connection'}
            onPress={
              busy
                ? () => {
                    stopTest()
                    setStatus('')
                  }
                : editingAddress || editingKey || keyBusy
                  ? undefined
                  : () => {
                      void test()
                    }
            }
          />
          {status !== '' && (
            <Text accessibilityLiveRegion="polite" style={[styles.message, { color: colors.textMuted }]}>
              {status}
            </Text>
          )}
        </>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  toggleRow: {
    minHeight: space.xxxl,
    paddingHorizontal: space.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm
  },
  label: { fontSize: type.body, flexShrink: 1 },
  message: { fontSize: type.ui, paddingHorizontal: space.lg, paddingVertical: space.sm },
  input: {
    fontSize: type.body,
    minHeight: space.xxxl,
    marginHorizontal: space.lg,
    marginVertical: space.xs,
    paddingHorizontal: space.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.control
  }
})
