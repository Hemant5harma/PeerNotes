import { Check, FileText, FolderClosed, LockKeyhole, Plug, ShieldCheck } from 'lucide-react'
import { useEffect, useState, useCallback, useRef } from 'react'
import { call } from '../../api'
import { userMessage } from '../../labels'
import type { Space, Folder } from '../../types'
import { folderAncestry, buildTree, type TreeNode } from '../../folderTree'
import { useBackendEvent } from '../../hooks/useBackendEvent'
import { useToasts } from '../../hooks/useToasts'
import type { Marks } from './Privacy'

const clients = ['ChatGPT', 'Claude', 'MCP'] as const
type Client = (typeof clients)[number]
const clientLabel = (client: Client) => (client === 'MCP' ? 'Other MCP client' : client + ' Desktop')
type Level = 'off' | 'read' | 'write'
type Grant = {
  spaces: Record<string, Level>
  folders: Record<string, Record<string, Level>>
  destination?: { spaceId: string; folderId: string }
  seen?: number
  temporary: boolean
  allowHandwriting?: boolean
}
type Info = {
  enabled: boolean
  running: boolean
  helper: string
  url: string | null
  error: string | null
  clients: Partial<Record<Client, Grant>>
  activity: { id: string; client?: string; tool: string; ok?: boolean; spaceName: string; at: string }[]
}
type Tree = {
  folders: { folderId: string; name: string; parentId: string | null; access: Level }[]
  notes: { noteId: string; name: string; folderId: string }[]
}
const levels = { off: 'Off', read: 'Read only', write: 'Read & write' }

function flatten(nodes: TreeNode[], depth = 0): { folder: Folder; depth: number }[] {
  return nodes.flatMap((n) => [{ folder: n.folder, depth }, ...flatten(n.children, depth + 1)])
}

export function AiAccessSection() {
  const [info, setInfo] = useState<Info | null>(null)
  const [client, select] = useState<Client>('ChatGPT')
  const [spaces, setSpaces] = useState<Space[]>([])
  const [chosen, choose] = useState('')
  const [model, setModel] = useState<{
    id: string
    key: string
    folders: Folder[]
    marks: Marks
    preview: Tree
  } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, bump] = useState(0)
  const { add } = useToasts()
  const seq = useRef(0)
  const refresh = useCallback(async () => {
    const turn = ++seq.current
    try {
      const [value, items] = await Promise.all([call<Info>('app.mcpInfo', {}), call<Space[]>('spaces.list', {})])
      if (turn !== seq.current) return
      setInfo(value)
      setSpaces(items)
    } catch (err) {
      if (turn === seq.current) setError(userMessage(err))
    }
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  useEffect(() => {
    if (!info?.enabled || busy) return
    const timer = setInterval(refresh, 4000)
    return () => clearInterval(timer)
  }, [refresh, busy, info?.enabled])
  useBackendEvent('space.changed', () => {
    bump((x) => x + 1)
  })
  const space = spaces.find((s) => s.spaceId === chosen) ?? spaces[0]
  const spaceId = space?.spaceId
  const config = info?.clients[client]
  const connected = !!config
  const grant = JSON.stringify({ level: config?.spaces[spaceId] ?? 'off', folders: config?.folders[spaceId] ?? {} })
  useEffect(() => {
    if (!connected || !spaceId || !info?.enabled) return
    let live = true
    setModel(null)
    void Promise.all([
      call<Folder[]>('folders.list', { spaceId }),
      call<Marks>('privacy.list', { spaceId }),
      call<Tree>('privacy.preview', { spaceId, grant: JSON.parse(grant) })
    ])
      .then(([folders, marks, preview]) => {
        if (live) setModel({ id: spaceId, key: grant, folders, marks, preview })
      })
      .catch(() => {
        if (live) setError('Could not verify privacy in this space. Try again after it finishes syncing.')
      })
    return () => {
      live = false
    }
  }, [spaceId, client, grant, revision, connected, info?.enabled])
  const view = model && model.id === spaceId && model.key === grant ? model : null
  const path = (folderId: string) =>
    folderAncestry(folderId, view?.folders ?? [])
      .map((f) => f.name)
      .join(' › ')
  function visiblePath(folderId: string) {
    const folders = view?.preview.folders ?? []
    const names: string[] = []
    for (let f = folders.find((x) => x.folderId === folderId); f;) {
      names.unshift(f.name)
      const parent = f.parentId
      f = folders.find((x) => x.folderId === parent)
    }
    return names.join(' › ')
  }
  async function change(action: string, params: Record<string, unknown> = {}) {
    if (busy) return
    ++seq.current
    setBusy(true)
    setError('')
    try {
      if (action === 'toggle') {
        await call('app.setSettings', { aiAccess: !info?.enabled })
        await refresh()
      } else {
        setInfo(await call<Info>('app.mcpClient', { client, action, ...params }))
        if (action === 'copy')
          add({
            message: 'Connection key copied. Paste it only in the assistant settings. Clipboard clears in 60 seconds.'
          })
        if (action === 'test') add({ message: 'PeerNotes responded to the local connection test.' })
      }
    } catch (err) {
      setError(userMessage(err))
    } finally {
      setBusy(false)
    }
  }
  function level(name: string, folderId?: string) {
    const value = folderId ? (config?.folders[spaceId]?.[folderId] ?? 'inherit') : (config?.spaces[spaceId] ?? 'off')
    return (
      <select
        aria-label={client + ' access to ' + name}
        value={value}
        disabled={busy}
        onChange={(event) => void change('grant', { spaceId, folderId, level: event.target.value })}
      >
        {folderId ? <option value="inherit">Inherit</option> : null}
        {Object.entries(levels).map(([id, title]) => (
          <option key={id} value={id} disabled={id === 'write' && space.access !== 'edit'}>
            {title}
          </option>
        ))}
      </select>
    )
  }
  const selected = config?.destination
  const writable = view?.preview.folders.filter((f) => f.access === 'write') ?? []
  const destination =
    selected?.spaceId === spaceId && writable.some((f) => f.folderId === selected?.folderId) ? selected?.folderId : ''
  return (
    <section className="settings-category pn-assistants" aria-labelledby="ai-access-heading" data-section="ai-access">
      <h3 id="ai-access-heading" className="settings-category-title">
        AI access
      </h3>
      <div className="settings-row">
        <div className="settings-row-main">
          <div className="settings-row-text">
            <div id="ai-switch" className="settings-row-label">
              Connect desktop assistants
            </div>
            <p className="settings-row-desc">
              Only the spaces and folders you choose are available. Your assistant may send permitted text and images to
              its provider. To use a ChatGPT plan inside PeerNotes, open AI writing.
            </p>
          </div>
          <button
            role="switch"
            aria-checked={!!info?.enabled}
            aria-labelledby="ai-switch"
            className={'settings-switch ' + (info?.enabled ? 'on' : '')}
            onClick={() => void change('toggle')}
            disabled={!info || busy}
          >
            <span className="settings-switch-knob" />
          </button>
        </div>
        <p className="pn-privacy">
          <ShieldCheck size={17} />
          <span>
            Right-click a note or folder and choose <strong>Make private from AI</strong>. This overrides all assistant
            permissions, including access to an entire space.
          </span>
        </p>
      </div>
      {error || info?.error ? (
        <p className="error-text" role="alert">
          {error || info?.error}
        </p>
      ) : null}
      {info?.enabled && (
        <>
          <div className="settings-row">
            <div className="settings-options settings-options-segmented" role="group" aria-label="Assistant">
              {clients.map((name) => (
                <button
                  key={name}
                  className={'settings-segment ' + (client === name ? 'selected' : '')}
                  aria-pressed={client === name}
                  disabled={busy}
                  onClick={() => {
                    select(name)
                    setError('')
                  }}
                >
                  {clientLabel(name)}
                </button>
              ))}
            </div>
            <div className="ai-space-row">
              <div>
                <strong>{clientLabel(client)}</strong>
                <p className="settings-row-desc">
                  {!info.running
                    ? 'Waiting for local server…'
                    : !connected
                      ? 'No access yet'
                      : config.seen
                        ? 'Last request at ' + new Date(config.seen).toLocaleTimeString()
                        : 'Ready for setup'}
                </p>
              </div>
              <button
                className={connected ? 'button-secondary' : 'button-primary'}
                disabled={busy || (!connected && !info.running)}
                onClick={() => void change(connected ? 'disconnect' : 'connect')}
              >
                {connected ? 'Disconnect' : 'Connect ' + client}
              </button>
            </div>
            {connected && (
              <details className="pn-connection" key={client} open={!config.seen}>
                <summary>
                  <Plug size={15} /> Set up {clientLabel(client)}
                </summary>
                <p className="settings-row-desc">
                  {client === 'MCP' ? (
                    <>
                      In your assistant’s local MCP settings, choose STDIO. Set the command to <code>node</code>. Add
                      the copied helper path as the first argument and <code>mcp</code> as the second. Set{' '}
                      <code>PEERNOTES_MCP_TOKEN</code> to the connection key. Use this key for one assistant only.
                      Restrict file access separately.
                    </>
                  ) : client === 'Claude' ? (
                    'Install the PeerNotes .mcpb file in Desktop Extensions. Paste the connection key into its secure field. Add the optional skill ZIP under Skills.'
                  ) : (
                    'In ChatGPT, go to Settings → MCP servers → Add server. Choose STDIO, use node as the command and paste the helper path as one argument. Set PEERNOTES_CHATGPT_TOKEN to your key in the server environment. Save and restart the server. The optional plugin includes the skill.'
                  )}
                </p>
                <p className="settings-row-desc">
                  Keep the key out of chat.{' '}
                  {config.temporary ? 'Secure storage is unavailable. Reconnect after restarting PeerNotes.' : ''}
                </p>
                <div className="pn-buttons">
                  {client !== 'Claude' && (
                    <button
                      className="button-secondary"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(info.helper)
                          add({ message: 'Helper path copied.' })
                        } catch {
                          setError('Could not copy the setup details.')
                        }
                      }}
                    >
                      Copy helper path
                    </button>
                  )}
                  {client !== 'MCP' && (
                    <button className="button-secondary" disabled={busy} onClick={() => void change('reveal')}>
                      Show {client === 'Claude' ? 'extension' : 'plugin'}
                    </button>
                  )}
                  <button
                    className="button-secondary"
                    disabled={busy}
                    onClick={() => void change('reveal', { skill: true })}
                  >
                    Show skill
                  </button>
                  <button className="button-secondary" disabled={busy} onClick={() => void change('copy')}>
                    Copy key
                  </button>
                  <button className="button-secondary" disabled={busy} onClick={() => void change('test')}>
                    Test connection
                  </button>
                </div>
              </details>
            )}
          </div>
          {connected && (
            <div className="settings-row">
              <div className="settings-row-main">
                <div className="settings-row-text">
                  <div id="mcp-handwriting-label" className="settings-row-label">
                    Allow this assistant to read handwritten pages
                  </div>
                  <p id="mcp-handwriting-hint" className="settings-row-desc">
                    The assistant can send saved page images from all its allowed folders to its provider. Private notes
                    stay hidden. Restart the assistant after enabling this option.
                  </p>
                </div>
                <button
                  role="switch"
                  aria-checked={!!config.allowHandwriting}
                  aria-labelledby="mcp-handwriting-label"
                  aria-describedby="mcp-handwriting-hint"
                  className={'settings-switch ' + (config.allowHandwriting ? 'on' : '')}
                  onClick={() => void change('handwriting', { enabled: !config.allowHandwriting })}
                  disabled={busy}
                >
                  <span className="settings-switch-knob" />
                </button>
              </div>
            </div>
          )}
          {connected && space && (
            <div className="settings-row">
              <div className="ai-space-row">
                <strong>Permissions</strong>
                <select
                  aria-label="Space"
                  value={spaceId}
                  onChange={(e) => {
                    choose(e.target.value)
                    setError('')
                  }}
                >
                  {spaces.map((s) => (
                    <option value={s.spaceId} key={s.spaceId}>
                      {s.name || 'Untitled space'}
                    </option>
                  ))}
                </select>
              </div>
              <p className="settings-row-desc">
                Choose a whole space or set individual folder rules. Subfolders inherit the closest rule. Each change to
                a note needs your approval.
              </p>
              <div className="pn-scope">
                <div className="pn-location">
                  <strong>Whole space</strong>
                  {level(space.name)}
                </div>
                {view &&
                  flatten(buildTree(view.folders)).map(({ folder, depth }) => {
                    const hidden = view.marks.blockedFolders.includes(folder.folderId)
                    return (
                      <div className="pn-location" key={folder.folderId}>
                        <span style={{ paddingLeft: Math.min(depth, 5) * 12 }} title={path(folder.folderId)}>
                          <FolderClosed size={15} />
                          <span>{folder.name}</span>
                        </span>
                        {hidden ? (
                          <span className="pn-hidden">
                            <LockKeyhole size={14} />
                            Private
                          </span>
                        ) : (
                          level(path(folder.folderId), folder.folderId)
                        )}
                      </div>
                    )
                  })}
              </div>
              {view && (
                <>
                  <div className="ai-space-row">
                    <label htmlFor="pn-save-to">Save new notes to</label>
                    <select
                      id="pn-save-to"
                      value={destination}
                      disabled={busy}
                      onChange={(e) => void change('destination', { spaceId, folderId: e.target.value || null })}
                    >
                      <option value="">
                        {selected && !destination ? 'Clear saved destination' : 'Ask for a folder'}
                      </option>
                      {writable.map((f) => (
                        <option key={f.folderId} value={f.folderId}>
                          {path(f.folderId)}
                        </option>
                      ))}
                    </select>
                  </div>
                  {selected && !destination ? (
                    <p className="settings-row-desc">
                      The saved destination is elsewhere or unavailable.{' '}
                      <button className="button-ghost" onClick={() => void change('destination', { folderId: null })}>
                        Clear
                      </button>
                    </p>
                  ) : null}
                  <details className="pn-connection">
                    <summary>
                      <Check size={16} />
                      What {client} can see in this space ({view.preview.notes.length})
                    </summary>
                    {!view.preview.notes.length ? (
                      <p className="settings-row-desc">No visible notes.</p>
                    ) : (
                      view.preview.notes.map((n) => (
                        <div className="pn-found" key={n.noteId}>
                          <FileText size={14} />
                          {visiblePath(n.folderId)} › {n.name || 'Untitled'}
                        </div>
                      ))
                    )}
                  </details>
                </>
              )}
            </div>
          )}
          <div className="settings-row">
            <div className="settings-row-label">Recent activity</div>
            {info.activity.length ? (
              <ul className="ai-activity">
                {info.activity.map((a) => (
                  <li key={a.id}>
                    <span>{a.client}</span>
                    <span className="ai-activity-tool">{a.tool}</span>
                    <span className="ai-activity-space">{a.ok === false ? 'Declined' : a.spaceName}</span>
                    <span className="ai-activity-time">{new Date(a.at).toLocaleTimeString()}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="settings-row-desc">No assistant requests yet.</p>
            )}
            <p className="settings-row-desc">
              Turning off AI access disconnects all assistants and clears their permissions on this computer.
            </p>
          </div>
        </>
      )}
    </section>
  )
}
