import { ExternalLink } from 'lucide-react'
import React from 'react'
import { call } from '../../api'

export const TOKEN_HELP_URL = 'https://github.com/settings/personal-access-tokens/new'

export function openHelp(): void {
  void call('app.openExternal', { url: TOKEN_HELP_URL }).catch(() => {})
}

/**
 * Password field for the GitHub token. The value is held only while typing; the
 * caller sends it straight to the main process (safeStorage) and clears it. It is
 * never echoed back, so there is no "show" control and no stored value to reveal.
 */
export function TokenField({
  value,
  onChange,
  autoFocus,
  onEnter
}: {
  value: string
  onChange: (v: string) => void
  autoFocus?: boolean
  onEnter?: () => void
}) {
  return (
    <div className="backup-field">
      <label className="backup-label" htmlFor="backup-token-input">
        GitHub token
      </label>
      <input
        id="backup-token-input"
        className="text-input"
        type="password"
        autoComplete="off"
        spellCheck={false}
        autoFocus={autoFocus}
        value={value}
        placeholder="github_pat_…"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && onEnter) {
            e.preventDefault()
            onEnter()
          }
        }}
      />
      <p className="backup-hint">
        Create a fine-grained token for this repository only, with Contents set to Read and write.{' '}
        <button type="button" className="backup-link" onClick={openHelp}>
          How to create a token <ExternalLink size={12} aria-hidden="true" />
        </button>
      </p>
    </div>
  )
}
