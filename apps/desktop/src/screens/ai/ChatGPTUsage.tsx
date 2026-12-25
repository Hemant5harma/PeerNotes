import React from 'react'
import { call } from '../../api'
import { useToasts } from '../../hooks/useToasts'

export function ChatGPTUsage() {
  const { add } = useToasts()
  return (
    <div className="ai-writing-buttons">
      <span className="settings-row-desc">Using ChatGPT plan</span>
      <button
        className="button-ghost"
        type="button"
        onClick={() => {
          void call('app.openExternal', { url: 'https://chatgpt.com/settings/usage' }).catch(() =>
            add({ message: 'Could not open ChatGPT settings.' })
          )
        }}
      >
        Manage usage
      </button>
    </div>
  )
}
