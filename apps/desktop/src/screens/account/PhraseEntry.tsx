// 24 boxes for typing a recovery phrase. Words autocomplete from the BIP39
// English list, a paste of the whole phrase fills every box, and a word the
// core flagged (INVALID_PHRASE details.wordIndex) is highlighted.

import { wordlist } from '@scure/bip39/wordlists/english'
import React, { useRef, useState } from 'react'

export const PHRASE_LENGTH = 24
const WORDS = new Set<string>(wordlist)

export function emptyPhrase(): string[] {
  return Array.from({ length: PHRASE_LENGTH }, () => '')
}

function suggestionsFor(prefix: string): string[] {
  if (prefix.length < 2) return []
  const out: string[] = []
  for (const w of wordlist) {
    if (w.startsWith(prefix)) {
      out.push(w)
      if (out.length >= 6) break
    }
  }
  return out
}

export function PhraseEntry({
  words,
  onChange,
  badIndexes = [],
  disabled = false
}: {
  words: string[]
  onChange: (words: string[]) => void
  badIndexes?: number[]
  disabled?: boolean
}) {
  const refs = useRef<Array<HTMLInputElement | null>>([])
  const [focused, setFocused] = useState<number | null>(null)

  function setWord(i: number, value: string) {
    const next = [...words]
    next[i] = value
    onChange(next)
  }

  function focusBox(i: number) {
    const el = refs.current[Math.max(0, Math.min(PHRASE_LENGTH - 1, i))]
    el?.focus()
    el?.select()
  }

  function fillFrom(start: number, parts: string[]) {
    const next = [...words]
    parts.forEach((p, k) => {
      if (start + k < PHRASE_LENGTH) next[start + k] = p
    })
    onChange(next)
    focusBox(Math.min(PHRASE_LENGTH - 1, start + parts.length))
  }

  function onInput(i: number, raw: string) {
    const parts = raw
      .toLowerCase()
      .split(/[\s,;]+/)
      .filter(Boolean)
    if (parts.length > 1) {
      fillFrom(i, parts)
      return
    }
    const w = (parts[0] ?? '').replace(/[^a-z]/g, '')
    setWord(i, w)
    // A word that is complete and unambiguous moves on by itself once it has
    // a trailing space.
    if (/\s$/.test(raw) && w && WORDS.has(w)) focusBox(i + 1)
  }

  function accept(i: number, word: string) {
    setWord(i, word)
    focusBox(i + 1)
  }

  const current = focused !== null ? (words[focused] ?? '') : ''
  const suggestions = focused !== null && !WORDS.has(current) ? suggestionsFor(current) : []

  return (
    <div className="phrase-entry">
      <div className="phrase-grid" role="group" aria-label="Recovery phrase, 24 words">
        {words.map((w, i) => {
          const unknown = w !== '' && !WORDS.has(w) && focused !== i
          const bad = badIndexes.includes(i)
          return (
            <label key={i} className={`phrase-cell phrase-cell-input ${bad || unknown ? 'bad' : ''}`}>
              <span className="phrase-num">{i + 1}</span>
              <input
                ref={(el) => {
                  refs.current[i] = el
                }}
                className="phrase-input"
                type="text"
                value={w}
                disabled={disabled}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                aria-label={`Word ${i + 1}`}
                aria-invalid={bad || unknown}
                onFocus={() => setFocused(i)}
                onBlur={() => setFocused((f) => (f === i ? null : f))}
                onChange={(e) => onInput(i, e.target.value)}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && suggestions.length > 0) {
                    e.preventDefault()
                    accept(i, suggestions[0])
                  } else if (e.key === 'Enter') {
                    e.preventDefault()
                    focusBox(i + 1)
                  } else if (e.key === 'Backspace' && w === '' && i > 0) {
                    e.preventDefault()
                    focusBox(i - 1)
                  }
                }}
              />
            </label>
          )
        })}
      </div>
      <div className="phrase-suggest" aria-live="polite">
        {suggestions.map((s) => (
          <button
            key={s}
            type="button"
            className="button-secondary phrase-suggest-item"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => focused !== null && accept(focused, s)}
          >
            {s}
          </button>
        ))}
      </div>
    </div>
  )
}

export function phraseComplete(words: string[]): boolean {
  return words.length === PHRASE_LENGTH && words.every((w) => WORDS.has(w))
}
