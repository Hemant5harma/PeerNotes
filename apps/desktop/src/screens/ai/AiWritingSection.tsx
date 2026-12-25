import React, { useEffect, useRef, useState } from 'react'
import { aiProviders, connectionStatus, type AiProvider } from '@peernotes/shared/ai'
import { ApiError, call } from '../../api'
import { writingDisclosure, type AiInfo } from './ai-writing'
import { Modal } from '../../components/Modal'
import { ChatGPTUsage } from './ChatGPTUsage'

type Draft = Pick<AiInfo, 'enabled' | 'provider' | 'model' | 'baseUrl'>

export function AiWritingSection() {
  const [saved, setSaved] = useState<AiInfo | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [key, setKey] = useState('')
  const [replacing, setReplacing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [models, setModels] = useState<string[]>([])
  const [labels, setLabels] = useState<string[]>([])
  const [welcome, setWelcome] = useState(false)
  const [signingIn, setSigningIn] = useState(false)
  const login = useRef('')
  const [status, setStatus] = useState('')
  const [error, setError] = useState(false)

  useEffect(() => {
    let active = true
    call<AiInfo>('ai.info').then(
      (info) => {
        if (active) {
          setSaved(info)
          setDraft(info)
        }
      },
      () => {
        if (active) {
          setError(true)
          setStatus('Could not load AI writing settings.')
        }
      }
    )
    return () => {
      active = false
      if (login.current) void call('ai.cancel', { requestId: login.current }).catch(() => {})
      login.current = ''
    }
  }, [])

  function change(patch: Partial<Draft>, addressChanged = false) {
    setDraft((value) => value && { ...value, ...patch })
    setStatus('')
    if (addressChanged) {
      setKey('')
      setReplacing(false)
      setModels([])
      setLabels([])
    }
  }

  async function submit(action: 'save' | 'remove' | 'models' | 'test' | 'signIn' | 'signOut', account?: true | string) {
    if (!draft || busy) return
    setBusy(true)
    setStatus('')
    setError(false)
    const requestId = action === 'signIn' ? crypto.randomUUID() : ''
    login.current = requestId
    try {
      const { enabled, provider, model, baseUrl } = draft
      let info = await call<AiInfo>('ai.save', {
        enabled,
        provider,
        model,
        baseUrl,
        ...(action === 'remove' ? { key: '' } : key ? { key } : {})
      })
      setSaved(info)
      setDraft(info)
      setKey('')
      setReplacing(false)
      if (action === 'signOut') {
        const next = await call<AiInfo>('ai.signOut')
        setSaved(next)
        change({ model: '' }, true)
        setStatus('Signed out of ChatGPT on this device.')
        return
      }
      if (action === 'signIn') {
        if (login.current !== requestId) return
        setSigningIn(true)
        info = await call<AiInfo>('ai.signIn', { requestId, account })
        if (login.current !== requestId) return
        login.current = ''
        setSigningIn(false)
        setSaved(info)
        setDraft(info)
        if (info.chatgpt?.firstSignIn) setWelcome(true)
      }
      if (provider === 'chatgpt' && (action === 'signIn' || action === 'models')) {
        const list = await call<{ models: string[]; labels: string[] }>('ai.test')
        setModels(list.models)
        setLabels(list.labels)
        if (!list.models.includes(info.model)) setDraft({ ...info, model: '' })
        setStatus(
          list.models.length ? 'Choose a model and save your settings.' : 'No models available for this account.'
        )
      } else if (action === 'models') {
        const list = await call<string[]>('ai.models')
        setModels(list)
        setStatus(list.length ? 'Models loaded.' : 'No models listed. Enter the model name.')
      } else if (action === 'test') {
        const { models: list, suggestedModel } = await call<{ models: string[]; suggestedModel?: string }>('ai.test')
        setModels(list)
        if (!info.model && suggestedModel) {
          setDraft({ ...info, model: suggestedModel })
        }
        setStatus(connectionStatus(info.provider))
      } else {
        setStatus(action === 'remove' ? 'Key removed.' : 'Settings saved.')
      }
    } catch (err) {
      setError(true)
      setStatus(err instanceof ApiError ? err.message : 'Could not complete this request.')
      if (draft.provider === 'chatgpt') {
        const current = await call<AiInfo>('ai.info').catch(() => null)
        if (current) setSaved(current)
      }
    } finally {
      login.current = ''
      setSigningIn(false)
      setBusy(false)
    }
  }

  const customAddress = draft?.provider === 'custom' || draft?.provider === 'ollama'
  const chatgpt = draft?.provider === 'chatgpt'
  const plan = saved?.chatgpt
  const savedKey =
    saved?.hasKey &&
    saved.provider === draft?.provider &&
    (draft?.provider !== 'custom' || saved.baseUrl === draft.baseUrl.trim())

  return (
    <section className="settings-category" aria-labelledby="settings-sec-ai-writing">
      <h3 id="settings-sec-ai-writing" className="settings-category-title">
        AI writing
      </h3>
      {draft && saved ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void submit('save')
          }}
        >
          <fieldset className="ai-writing-fields" disabled={busy}>
            <label className="ai-writing-toggle">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(event) => change({ enabled: event.target.checked })}
              />
              Enable AI writing
            </label>
            <div className="form-row">
              <label htmlFor="ai-writing-provider">Provider</label>
              <select
                id="ai-writing-provider"
                className="text-input"
                value={draft.provider}
                onChange={(event) => {
                  const provider = event.target.value as AiProvider
                  change({ provider, model: '', baseUrl: aiProviders[provider].baseUrl }, true)
                }}
              >
                {Object.entries(aiProviders).map(([id, provider]) => (
                  <option key={id} value={id}>
                    {provider.label}
                  </option>
                ))}
              </select>
            </div>
            {customAddress ? (
              <div className="form-row">
                <label htmlFor="ai-writing-address">Server address</label>
                <input
                  id="ai-writing-address"
                  className="text-input"
                  type="text"
                  inputMode="url"
                  maxLength={2048}
                  placeholder="https://example.com/v1"
                  value={draft.baseUrl}
                  onChange={(event) => change({ baseUrl: event.target.value }, true)}
                />
              </div>
            ) : null}
            {chatgpt ? (
              <div className="form-row">
                {!saved.secureStorage ? (
                  <p role="alert" className="error-text">
                    Unlock secure storage on this computer to use ChatGPT.
                  </p>
                ) : plan?.signedIn ? (
                  <>
                    <div className="ai-writing-buttons">
                      <span>{plan.email || 'Signed in to ChatGPT'}</span>
                      <button type="button" className="button-secondary" onClick={() => void submit('signOut')}>
                        Sign out
                      </button>
                    </div>
                    <ChatGPTUsage />
                  </>
                ) : (
                  <>
                    <p className="settings-row-desc">
                      Sign in through your browser to use your ChatGPT plan. No API key is needed.
                    </p>
                    {plan?.accounts?.length ? (
                      <div className="ai-writing-buttons">
                        {plan.accounts.map(({ id, label }) => (
                          <button
                            type="button"
                            className="button-secondary"
                            key={id}
                            disabled={!draft.enabled}
                            onClick={() => void submit('signIn', id)}
                          >
                            Continue as {label}
                          </button>
                        ))}
                        <button
                          type="button"
                          className="button-secondary"
                          disabled={!draft.enabled}
                          onClick={() => void submit('signIn', true)}
                        >
                          Use another account
                        </button>
                      </div>
                    ) : (
                      <button
                        className="button-primary chatgpt-continue"
                        type="button"
                        disabled={!draft.enabled}
                        onClick={() => void submit('signIn')}
                      >
                        Continue with ChatGPT
                      </button>
                    )}
                  </>
                )}
              </div>
            ) : draft.provider !== 'ollama' ? (
              <div className="form-row">
                {savedKey && !replacing ? (
                  <div className="ai-writing-buttons">
                    <span>Key saved</span>
                    <button type="button" className="button-secondary" onClick={() => setReplacing(true)}>
                      Replace
                    </button>
                    <button type="button" className="button-secondary" onClick={() => void submit('remove')}>
                      Remove
                    </button>
                  </div>
                ) : (
                  <>
                    <label htmlFor="ai-writing-key">API key{draft.provider === 'custom' ? ' (optional)' : ''}</label>
                    <input
                      id="ai-writing-key"
                      className="text-input"
                      type="password"
                      autoComplete="new-password"
                      autoFocus={replacing}
                      spellCheck={false}
                      maxLength={8192}
                      value={key}
                      onChange={(event) => setKey(event.target.value)}
                    />
                  </>
                )}
                {!saved.secureStorage || (savedKey && saved.keyTemporary) ? (
                  <p className="settings-row-desc">PeerNotes will forget the key when the app closes.</p>
                ) : null}
              </div>
            ) : null}
            {chatgpt ? (
              plan?.signedIn && (
                <div className="form-row">
                  <label htmlFor="ai-writing-model">Model</label>
                  <select
                    id="ai-writing-model"
                    className="text-input"
                    value={draft.model}
                    onChange={(event) => change({ model: event.target.value })}
                  >
                    <option value="">{models.length ? 'Choose a model' : 'Load available models'}</option>
                    {draft.model && !models.includes(draft.model) && <option value={draft.model}>{draft.model}</option>}
                    {models.map((model, index) => (
                      <option key={model} value={model}>
                        {labels[index] || model}
                      </option>
                    ))}
                  </select>
                </div>
              )
            ) : (
              <div className="form-row">
                <label htmlFor="ai-writing-model">Model</label>
                <input
                  id="ai-writing-model"
                  className="text-input"
                  list="ai-writing-models"
                  maxLength={256}
                  value={draft.model}
                  onChange={(event) => change({ model: event.target.value })}
                />
                <datalist id="ai-writing-models">
                  {models.map((model) => (
                    <option key={model} value={model} />
                  ))}
                </datalist>
              </div>
            )}
            <p className="settings-row-desc">{writingDisclosure(draft.provider, draft.baseUrl)}</p>
            <div className="ai-writing-buttons">
              <button type="submit" className="button-primary">
                Save settings
              </button>
              {(!chatgpt || plan?.signedIn) && (
                <button
                  type="button"
                  className="button-secondary"
                  disabled={!draft.enabled}
                  onClick={() => void submit('models')}
                >
                  Load models
                </button>
              )}
              {!chatgpt && (
                <button
                  type="button"
                  className="button-secondary"
                  disabled={!draft.enabled}
                  onClick={() => void submit('test')}
                >
                  Test
                </button>
              )}
            </div>
          </fieldset>
        </form>
      ) : null}
      <p className={error ? 'error-text' : 'settings-row-desc'} role="status">
        {signingIn ? 'Complete sign-in in your browser.' : busy ? 'Working…' : status || (!draft ? 'Loading…' : '')}
      </p>
      {signingIn && (
        <button
          type="button"
          className="button-secondary"
          onClick={() => {
            void call('ai.cancel', { requestId: login.current }).catch(() => {})
          }}
        >
          Cancel sign-in
        </button>
      )}
      {welcome && (
        <Modal
          title="You’re using your ChatGPT plan"
          onClose={() => setWelcome(false)}
          actions={
            <button className="button-primary" onClick={() => setWelcome(false)}>
              Got it
            </button>
          }
        >
          <p>
            Eligible writing and transcription requests use your ChatGPT plan or credits. Review usage in ChatGPT
            settings.
          </p>
          <ChatGPTUsage />
        </Modal>
      )}
    </section>
  )
}
