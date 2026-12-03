import { Copy } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { call } from '../../api'
import { useToasts } from '../../hooks/useToasts'
import { userMessage } from '../../labels'
import type { Space } from '../../types'

type Level = 'off' | 'read' | 'write'
type WriteMode = 'ask' | 'all'

const WRITE_MODES: { id: WriteMode; label: string }[] = [
  { id: 'ask', label: 'Ask before each change' },
  { id: 'all', label: 'Allow everything' }
]

interface McpInfo {
  enabled: boolean
  running: boolean
  error: string | null
  url: string | null
  token: string | null
  spaces: Record<string, 'read' | 'write'>
  writeMode: WriteMode
  alwaysAllow: string[]
  activity: { id: string; tool: string; spaceName: string; description: string; at: string }[]
}

const LEVELS: { id: Level; label: string }[] = [
  { id: 'off', label: 'None' },
  { id: 'read', label: 'Read' },
  { id: 'write', label: 'Read & write' }
]

export function AiAccessSection() {
  const [info, setInfo] = useState<McpInfo | null>(null)
  const [spaces, setSpaces] = useState<Space[]>([])
  const [error, setError] = useState<string | null>(null)
  const { add: addToast } = useToasts()

  const refresh = useCallback(async () => {
    try {
      setInfo(await call<McpInfo>('app.mcpInfo', {}))
      setSpaces(await call<Space[]>('spaces.list', {}))
    } catch (e) {
      setError(userMessage(e))
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Keep the activity list current while the section is open and the server is on.
  useEffect(() => {
    if (!info?.enabled) return
    const t = setInterval(() => {
      call<McpInfo>('app.mcpInfo', {})
        .then(setInfo)
        .catch(() => {})
    }, 3000)
    return () => clearInterval(t)
  }, [info?.enabled])

  async function toggle() {
    if (!info) return
    setError(null)
    try {
      await call('app.setSettings', { aiAccess: !info.enabled })
      setInfo(await call<McpInfo>('app.mcpInfo', {}))
    } catch (e) {
      setError(`AI access didn't change: ${userMessage(e)}`)
    }
  }

  async function setLevel(spaceId: string, level: Level) {
    setError(null)
    try {
      setInfo(await call<McpInfo>('app.mcpSetSpace', { spaceId, level }))
    } catch (e) {
      setError(`Access didn't change: ${userMessage(e)}`)
    }
  }

  async function setWriteMode(mode: WriteMode) {
    setError(null)
    try {
      await call('app.setSettings', { mcpWriteMode: mode })
      setInfo(await call<McpInfo>('app.mcpInfo', {}))
    } catch (e) {
      setError(`AI changes setting didn't change: ${userMessage(e)}`)
    }
  }

  async function resetAlwaysAllow() {
    setError(null)
    try {
      setInfo(await call<McpInfo>('app.mcpResetAlwaysAllow', {}))
      addToast({ message: 'AI changes will ask again for every tool.' })
    } catch (e) {
      setError(`Always-allowed tools weren't reset: ${userMessage(e)}`)
    }
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text)
      addToast({ message: `${what} copied.` })
    } catch {
      addToast({ message: 'Copy didn’t work.' })
    }
  }

  const on = info?.enabled === true

  return (
    <section className="settings-category" aria-labelledby="settings-sec-ai" data-section="ai-access">
      <h3 id="settings-sec-ai" className="settings-category-title">
        AI access
      </h3>
      {error ? (
        <div className="error-text" role="alert">
          {error}
        </div>
      ) : null}

      <div className="settings-row">
        <div className="settings-row-main">
          <div className="settings-row-text">
            <div id="ai-access-label" className="settings-row-label">
              Let AI assistants use my notes
            </div>
            <p className="settings-row-desc">
              Starts a server on this computer only. An AI client that has the connection details below can reach the
              spaces you allow. Anything it changes is saved as an AI version you can restore.
            </p>
          </div>
          <div className="settings-row-control">
            <button
              role="switch"
              aria-checked={on}
              aria-labelledby="ai-access-label"
              className={`settings-switch ${on ? 'on' : ''}`}
              onClick={() => void toggle()}
              disabled={info === null}
            >
              <span className="settings-switch-knob" />
            </button>
          </div>
        </div>
        {on && info?.error ? (
          <div className="error-text" role="alert">
            {info.error}. Close the other program, then switch this off and on.
          </div>
        ) : null}
      </div>

      {on ? (
        <>
          <div className="settings-row" data-testid="ai-write-mode">
            <div className="settings-row-text">
              <div id="ai-write-mode-label" className="settings-row-label">
                AI changes
              </div>
              <p className="settings-row-desc">
                Ask shows a prompt before an AI client creates, edits, moves or deletes anything. Unanswered prompts are
                denied after 45 seconds.
              </p>
            </div>
            <div
              className="settings-options settings-options-segmented"
              role="radiogroup"
              aria-labelledby="ai-write-mode-label"
            >
              {WRITE_MODES.map((m) => (
                <button
                  key={m.id}
                  role="radio"
                  aria-checked={info?.writeMode === m.id}
                  data-option={m.id}
                  className={`settings-segment ${info?.writeMode === m.id ? 'selected' : ''}`}
                  onClick={() => void setWriteMode(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {info?.writeMode === 'ask' ? (
            <div className="settings-row" data-testid="ai-always-allow">
              <div className="settings-row-main">
                <div className="settings-row-text">
                  <div className="settings-row-label">Always allowed</div>
                  <p className="settings-row-desc">These run without asking. Space permissions still apply.</p>
                </div>
                <div className="settings-row-control">
                  <button
                    className="button-secondary"
                    onClick={() => void resetAlwaysAllow()}
                    disabled={info.alwaysAllow.length === 0}
                  >
                    Reset
                  </button>
                </div>
              </div>
              {info.alwaysAllow.length > 0 ? (
                <ul className="ai-always-allow" aria-label="Always-allowed AI tools">
                  {info.alwaysAllow.map((tool) => (
                    <li key={tool}>
                      <code>{tool}</code>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="settings-row-desc">None yet. Choose “Always allow” in a prompt to add a tool.</p>
              )}
            </div>
          ) : null}

          <div className="settings-row">
            <div className="settings-row-text">
              <div className="settings-row-label">Which spaces</div>
              <p className="settings-row-desc">Spaces start with no access.</p>
            </div>
            {spaces.map((s) => {
              const level: Level = info?.spaces[s.spaceId] ?? 'off'
              return (
                <div key={s.spaceId} className="ai-space-row">
                  <span className="ai-space-name">{s.name || 'Untitled space'}</span>
                  <div
                    className="settings-options settings-options-segmented"
                    role="radiogroup"
                    aria-label={`AI access to ${s.name}`}
                  >
                    {LEVELS.map((l) => (
                      <button
                        key={l.id}
                        role="radio"
                        aria-checked={level === l.id}
                        data-option={l.id}
                        className={`settings-segment ${level === l.id ? 'selected' : ''}`}
                        onClick={() => void setLevel(s.spaceId, l.id)}
                      >
                        {l.label}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>

          {info?.running && info.url && info.token ? (
            <div className="settings-row">
              <div className="settings-row-text">
                <div className="settings-row-label">Connect an AI client</div>
                <p className="settings-row-desc">
                  Add an MCP server of type “HTTP” with this address and send the token as a Bearer authorization
                  header. Keep the token private.
                </p>
              </div>
              <div className="ai-connect-row">
                <span className="ai-connect-label">Address</span>
                <code className="ai-connect-value" data-testid="ai-url">
                  {info.url}
                </code>
                <button className="button-secondary" onClick={() => void copy(info.url as string, 'Address')}>
                  <Copy size={14} /> Copy
                </button>
              </div>
              <div className="ai-connect-row">
                <span className="ai-connect-label">Token</span>
                <code className="ai-connect-value" data-testid="ai-token">
                  {info.token}
                </code>
                <button className="button-secondary" onClick={() => void copy(info.token as string, 'Token')}>
                  <Copy size={14} /> Copy
                </button>
              </div>
            </div>
          ) : null}

          <div className="settings-row">
            <div className="settings-row-text">
              <div className="settings-row-label">Recent activity</div>
            </div>
            {info && info.activity.length > 0 ? (
              <ul className="ai-activity" aria-label="Recent AI activity">
                {info.activity.map((a) => (
                  <li key={a.id}>
                    <span className="ai-activity-tool">{a.tool}</span>
                    {a.spaceName ? <span className="ai-activity-space"> · {a.spaceName}</span> : null}
                    <span className="ai-activity-time">{new Date(a.at).toLocaleTimeString()}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="settings-row-desc">Nothing yet. Requests from AI clients will show here.</p>
            )}
          </div>
        </>
      ) : null}
    </section>
  )
}
