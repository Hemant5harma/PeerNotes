// Shows the 24-word recovery phrase and the optional "type 3 words back" check.
//
//   mode 'create': first run, calls account.createPhrase {confirm:true} on mount.
//   mode 'view'  : Settings -> Account, warning first, then account.showPhrase.
//
// Security: the words live only in this component's state and are dropped on
// unmount (and as soon as the check finishes). Nothing here copies them to the
// clipboard, logs them or writes them to storage. "Save as PDF / Print" uses a
// dedicated print view that exists only while the words are on screen.

import { Printer } from 'lucide-react'
import React, { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { call } from '../../api'
import { userMessage } from '../../labels'

type Step = 'warn' | 'show' | 'check'

export const PHRASE_WARNING = "Don't share this. Anyone with these words can read and change all your notes."

function pickThree(): number[] {
  const set = new Set<number>()
  while (set.size < 3) set.add(Math.floor(Math.random() * 24))
  return [...set].sort((a, b) => a - b)
}

export function PhraseFlow({
  mode,
  ownerName,
  onFinish,
  onSkip
}: {
  mode: 'create' | 'view'
  ownerName?: string
  /** Called when the person confirmed the phrase (check passed) or, in view mode, closed it. */
  onFinish: (saved: boolean) => void
  /** Create mode: leave without checking. The reminder then stays. */
  onSkip?: () => void
}) {
  const [step, setStep] = useState<Step>(mode === 'view' ? 'warn' : 'show')
  const [words, setWords] = useState<string[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [picks] = useState(pickThree)
  const [answers, setAnswers] = useState<string[]>(['', '', ''])

  // Drop the phrase from memory when this screen goes away.
  useEffect(() => () => setWords(null), [])

  async function load(method: 'account.createPhrase' | 'account.showPhrase') {
    setBusy(true)
    setError('')
    try {
      const res = await call<{ words: string[] }>(method, { confirm: true })
      setWords(res.words)
      setStep('show')
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (mode === 'create') void load('account.createPhrase')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const checkOk = useMemo(
    () => words !== null && picks.every((p, k) => answers[k].trim().toLowerCase() === words[p]),
    [words, picks, answers]
  )

  async function verify() {
    if (!words || busy) return
    if (!checkOk) {
      setError("Those words don't match. Check your copy and try again.")
      return
    }
    setBusy(true)
    setError('')
    try {
      await call('account.verifyPhrase', { words })
      setWords(null)
      onFinish(true)
    } catch (e) {
      setError(userMessage(e))
      setBusy(false)
    }
  }

  if (step === 'warn') {
    return (
      <div className="phrase-flow">
        <p className="phrase-warning" role="note">
          {PHRASE_WARNING}
        </p>
        <p className="muted">Make sure nobody is looking at your screen.</p>
        {error ? (
          <div className="error-text" role="alert">
            {error}
          </div>
        ) : null}
        <div className="modal-actions">
          <button className="button-secondary" onClick={() => onFinish(false)}>
            Cancel
          </button>
          <button className="button-primary" onClick={() => void load('account.showPhrase')} disabled={busy}>
            Show recovery phrase
          </button>
        </div>
      </div>
    )
  }

  if (!words) {
    return (
      <div className="phrase-flow">
        {error ? (
          <div className="error-text" role="alert">
            {error}
          </div>
        ) : (
          <p className="muted">Getting your recovery phrase…</p>
        )}
        {error ? (
          <div className="modal-actions">
            <button className="button-secondary" onClick={() => (onSkip ? onSkip() : onFinish(false))}>
              Close
            </button>
          </div>
        ) : null}
      </div>
    )
  }

  if (step === 'check') {
    return (
      <div className="phrase-flow">
        <p>Type these words from your copy to make sure you saved it.</p>
        <div className="phrase-check">
          {picks.map((p, k) => (
            <div className="form-row" key={p}>
              <label htmlFor={`phrase-check-${p}`}>Word {p + 1}</label>
              <input
                id={`phrase-check-${p}`}
                className="text-input"
                autoComplete="off"
                spellCheck={false}
                value={answers[k]}
                onChange={(e) => setAnswers((a) => a.map((v, j) => (j === k ? e.target.value : v)))}
              />
            </div>
          ))}
        </div>
        {error ? (
          <div className="error-text" role="alert">
            {error}
          </div>
        ) : null}
        <div className="modal-actions">
          <button
            className="button-secondary"
            onClick={() => {
              setError('')
              setStep('show')
            }}
          >
            Back
          </button>
          <button
            className="button-primary"
            onClick={() => void verify()}
            disabled={busy || answers.some((a) => !a.trim())}
          >
            Confirm
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="phrase-flow">
      <p className="phrase-warning" role="note">
        {PHRASE_WARNING}
      </p>
      <ol className="phrase-grid phrase-shown" aria-label="Your recovery phrase">
        {words.map((w, i) => (
          <li key={i} className="phrase-cell">
            <span className="phrase-num">{i + 1}</span>
            <span className="phrase-word">{w}</span>
          </li>
        ))}
      </ol>
      <p className="muted">
        Write the words down in order and keep them somewhere safe. If you lose all your devices and this phrase, your
        notes can't be recovered. No one, including us, has a copy.
      </p>
      <div className="modal-actions phrase-actions">
        <button className="button-secondary" onClick={() => window.print()}>
          <Printer size={16} /> Save as PDF / Print
        </button>
        {onSkip ? (
          <button className="button-ghost" onClick={onSkip}>
            Skip for now
          </button>
        ) : null}
        {mode === 'view' ? (
          <button className="button-secondary" onClick={() => onFinish(false)}>
            Close
          </button>
        ) : null}
        <button
          className="button-primary"
          onClick={() => {
            setError('')
            setStep('check')
          }}
        >
          I've saved it
        </button>
      </div>
      {createPortal(
        <div className="phrase-print" aria-hidden="true">
          <h1>PeerNotes recovery phrase</h1>
          {ownerName ? <p>Account: {ownerName}</p> : null}
          <p>
            <strong>{PHRASE_WARNING}</strong>
          </p>
          <ol>
            {words.map((w, i) => (
              <li key={i}>
                <span>{i + 1}</span> {w}
              </li>
            ))}
          </ol>
          <p>
            Keep this page somewhere safe. If you lose all your devices and this phrase, your notes can't be recovered.
          </p>
        </div>,
        document.body
      )}
    </div>
  )
}
