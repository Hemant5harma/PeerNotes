import * as Dialog from '@radix-ui/react-dialog'
import { Database, Download, Loader2, RotateCcw, Search, X } from 'lucide-react'
import React, { useEffect, useMemo, useState } from 'react'
import { call } from '../api'
import { useToasts } from '../hooks/useToasts'
import { userMessage } from '../labels'
import { settingShortcutLabel } from '../commands'
import { settingsFor, type SettingEntry } from '@peernotes/shared/settings'
import type { LayoutMode } from '../shell/layout'
import { resetSettings, useSetting } from '../settings-runtime'
import { SpellLanguagesControl } from './SpellLanguagesControl'
import { AccountSection } from '../screens/account/AccountSection'
import { UpdatesSection } from '../screens/settings/UpdatesSection'
import { BackupNavDot, BackupSection } from '../screens/backup/BackupSection'
import { AiAccessSection } from '../screens/ai/AiAccessSection'
import { AiWritingSection } from '../screens/ai/AiWritingSection'
import { AI_WRITING_SECTION } from '../screens/ai/ai-writing'
import { isBackupModalOpen, peekBackupView } from '../screens/backup/backupApi'

const Appearance = React.lazy(() => import('./Appearance'))
interface SettingsDialogProps {
  layout: LayoutMode
  open: boolean
  onOpenChange: (open: boolean) => void
  spaceId?: string
  /** Section to show each time the dialog opens (defaults to Account). */
  initialSection?: string
}

const ACCOUNT_SECTION = 'Your account & devices'
const DATA_SECTION = 'Your data'
const BACKUP_SECTION = 'Backup'
const AI_SECTION = 'AI access'

/** Dot colours for the accent setting: theme-aware CSS variables from themes.css. */
const ACCENT_DOTS: Record<string, string> = {
  teal: 'var(--swatch-teal)',
  iris: 'var(--swatch-iris)',
  plum: 'var(--swatch-plum)',
  graphite: 'var(--swatch-graphite)'
}

/** Writing-font previews map onto the same families the editor uses (themes.css). */
const FONT_PREVIEWS: Record<string, string> = {
  serif: 'var(--font-serif)',
  sans: 'var(--font-sans)',
  mono: 'var(--font-mono)'
}

export function SettingsDialog({ open, onOpenChange, spaceId, initialSection, layout }: SettingsDialogProps) {
  const [query, setQuery] = useState('')
  const [section, setSection] = useState<string>(ACCOUNT_SECTION)
  const [accountOverlay, setAccountOverlay] = useState(false)
  const [busy, setBusy] = useState<null | 'export'>(null)
  const [dataError, setDataError] = useState<string | null>(null)
  const [storage, setStorage] = useState<StorageStats | null>(null)
  const { add: addToast } = useToasts()

  // What is shown comes from the schema's platform flags (not from whatever
  // happens to have an applier), so a missing applier is caught by the tests.
  const entries = useMemo(() => settingsFor('desktop'), [])
  const sections = useMemo(() => {
    const names: string[] = [ACCOUNT_SECTION]
    for (const e of entries) if (!names.includes(e.category)) names.push(e.category)
    names.push(DATA_SECTION)
    names.push(BACKUP_SECTION)
    names.push(AI_WRITING_SECTION, AI_SECTION)
    names.push('Updates')
    return names
  }, [entries])

  const q = query.trim().toLowerCase()
  const matches = (e: SettingEntry) => e.label.toLowerCase().includes(q) || e.description.toLowerCase().includes(q)
  const dataMatches =
    q === '' || ['export', 'markdown', 'storage', 'your data'].some((w) => w.includes(q) || q.includes(w))

  const backupMatches =
    q === '' ||
    ['backup', 'git', 'github', 'restore', 'repository', 'token', 'encrypted'].some(
      (w) => w.includes(q) || q.includes(w)
    )

  const aiMatches =
    q === '' ||
    ['ai', 'mcp', 'assistant', 'claude', 'chatgpt', 'handwriting', 'access', 'token', 'activity'].some(
      (w) => w.includes(q) || q.includes(w)
    )

  const accountMatches =
    q === '' ||
    ['account', 'name', 'devices', 'device', 'recovery phrase', 'phrase', 'add a device'].some(
      (w) => w.includes(q) || q.includes(w)
    )

  const visibleSections =
    q === ''
      ? [section]
      : sections.filter((name) =>
          name === ACCOUNT_SECTION
            ? accountMatches
            : name === DATA_SECTION
              ? dataMatches
              : name === BACKUP_SECTION
                ? backupMatches
                : name === AI_SECTION
                  ? aiMatches
                  : name === AI_WRITING_SECTION
                    ? [
                        'ai writing',
                        'provider',
                        'model',
                        'api key',
                        'openai',
                        'chatgpt',
                        'claude',
                        'ollama',
                        'translate'
                      ].some((w) => w.includes(q))
                    : name === 'Updates'
                      ? ['updates', 'version', 'channel', 'stable', 'beta', 'automatic'].some((w) => w.includes(q))
                      : entries.some((e) => e.category === name && matches(e))
        )

  useEffect(() => {
    if (!open) return
    setQuery('')
    setDataError(null)
    setSection(initialSection ?? ACCOUNT_SECTION)
    if (peekBackupView()) setSection(BACKUP_SECTION)
    if (!spaceId) return
    let cancelled = false
    call<StorageStats>('storage.stats', { spaceId })
      .then((stats) => {
        if (!cancelled) setStorage(stats)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [open, spaceId, initialSection])

  async function exportMarkdown() {
    if (!spaceId || busy) return
    setBusy('export')
    setDataError(null)
    try {
      const res = await call<{ canceled: boolean; notes?: number; folder?: string }>('app.exportMarkdown', { spaceId })
      if (!res.canceled) {
        const n = res.notes ?? 0
        addToast({ message: `Exported ${n} ${n === 1 ? 'note' : 'notes'} to ${res.folder ?? 'the folder you chose'}` })
      }
    } catch (e) {
      setDataError(`Export didn't work: ${stripPeriod(userMessage(e))}.`)
    } finally {
      setBusy(null)
    }
  }

  function renderSection(name: string) {
    if (name === 'Updates') return <UpdatesSection key={name} />
    if (name === ACCOUNT_SECTION) return <AccountSection key={name} onOverlayChange={setAccountOverlay} />
    if (name === BACKUP_SECTION) return <BackupSection key={name} />
    if (name === AI_SECTION) return <AiAccessSection key={name} />
    if (name === AI_WRITING_SECTION) return <AiWritingSection key={name} />
    if (name === DATA_SECTION) {
      return (
        <section key={name} className="settings-category" aria-labelledby="settings-sec-data">
          <h3 id="settings-sec-data" className="settings-category-title">
            {DATA_SECTION}
          </h3>
          {dataError ? (
            <div className="error-text" role="alert">
              {dataError}
            </div>
          ) : null}
          {storage ? (
            <div className="settings-row">
              <div className="settings-row-main">
                <div className="settings-row-text">
                  <div className="settings-row-label">Size of this space</div>
                  <p className="settings-row-desc">
                    {storage.notes} {storage.notes === 1 ? 'note' : 'notes'} · {storage.folders}{' '}
                    {storage.folders === 1 ? 'folder' : 'folders'} · {storage.attachments}{' '}
                    {storage.attachments === 1 ? 'attachment' : 'attachments'} · about{' '}
                    {formatBytes(storage.estimatedBytes)}
                  </p>
                </div>
                <Database size={18} className="muted" aria-hidden="true" />
              </div>
            </div>
          ) : null}
          <div className="settings-row">
            <div className="settings-row-main">
              <div className="settings-row-text">
                <div className="settings-row-label">Export as Markdown</div>
                <p className="settings-row-desc">
                  Saves every note in this space as a Markdown (.md) file in a folder you choose, keeping your folders.
                </p>
              </div>
              <button className="button-secondary" onClick={exportMarkdown} disabled={busy !== null || !spaceId}>
                {busy === 'export' ? <Loader2 size={16} className="spinner" /> : <Download size={16} />} Export as
                Markdown…
              </button>
            </div>
          </div>
        </section>
      )
    }
    const rows = entries.filter((e) => e.category === name && (q === '' || matches(e)))
    if (name === 'Appearance')
      return (
        <React.Suspense key={name} fallback={<p role="status">Loading appearance…</p>}>
          <Appearance
            rows={rows}
            layout={layout}
            searching={!!q}
            renderRow={(entry) => <SettingRow key={entry.key} entry={entry} />}
          />
        </React.Suspense>
      )
    return (
      <section key={name} className="settings-category" aria-label={name}>
        <div className="settings-category-head">
          <h3 className="settings-category-title">{name}</h3>
          <button
            className="settings-reset button-ghost"
            onClick={() => void resetSettings(entries.filter((e) => e.category === name).map((e) => e.key))}
            title={`Reset ${name} to default`}
          >
            <RotateCcw size={13} /> Reset to default
          </button>
        </div>
        {rows.map((entry) => (
          <SettingRow key={entry.key} entry={entry} />
        ))}
      </section>
    )
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="settings-overlay" />
        <Dialog.Content
          className={`settings-dialog ${section === 'Appearance' || q ? 'settings-wide' : ''}`}
          aria-describedby="settings-desc"
          onEscapeKeyDown={(e) => {
            if (accountOverlay || isBackupModalOpen()) e.preventDefault()
          }}
        >
          <div className="settings-dialog-header">
            <Dialog.Title className="settings-dialog-title">Settings</Dialog.Title>
            <Dialog.Close asChild>
              <button className="settings-dialog-close button-ghost" aria-label="Close">
                <X size={18} />
              </button>
            </Dialog.Close>
          </div>
          <p id="settings-desc" className="settings-dialog-desc">
            {section === 'Appearance' || q
              ? 'Preview themes before applying. Other settings change right away.'
              : 'Changes apply right away.'}
          </p>
          <div className="settings-layout">
            <nav className="settings-nav" aria-label="Settings sections">
              {sections.map((name) => (
                <button
                  key={name}
                  className={`settings-nav-item ${q === '' && section === name ? 'active' : ''}`}
                  aria-current={q === '' && section === name ? 'page' : undefined}
                  onClick={() => {
                    setQuery('')
                    setSection(name)
                  }}
                >
                  {name}
                  {name === BACKUP_SECTION ? <BackupNavDot /> : null}
                </button>
              ))}
            </nav>
            <div className="settings-main">
              <div className="settings-search">
                <Search size={16} />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search settings…"
                  aria-label="Search settings"
                  className="settings-search-input"
                />
              </div>
              <div className="settings-dialog-body">
                {visibleSections.length === 0 ? (
                  <div className="settings-empty">No settings match “{query}”.</div>
                ) : (
                  visibleSections.map(renderSection)
                )}
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function SettingRow({ entry }: { entry: SettingEntry }) {
  const id = `setting-${entry.key.replace(/\./g, '-')}`
  const [value, setValue] = useSetting<unknown>(entry.key)
  const shortcut = settingShortcutLabel(entry.key)

  return (
    <div className="settings-row" data-setting-key={entry.key}>
      <div className="settings-row-main">
        <div className="settings-row-text">
          <div id={`${id}-label`} className="settings-row-label">
            {entry.label}
          </div>
          <p className="settings-row-desc">
            {entry.description}
            {shortcut ? <> ({shortcut})</> : null}
          </p>
          {entry.scope === 'synced' ? <p className="settings-row-synced">Applies to all your devices</p> : null}
        </div>
        {entry.control === 'toggle' ? (
          <div className="settings-row-control">
            <button
              role="switch"
              aria-checked={value === true}
              aria-labelledby={`${id}-label`}
              className={`settings-switch ${value === true ? 'on' : ''}`}
              onClick={() => setValue(value !== true)}
            >
              <span className="settings-switch-knob" />
            </button>
          </div>
        ) : null}
        {entry.control === 'stepper' && entry.type === 'number' && entry.allowedValues ? (
          <SettingStepper label={entry.label} values={entry.allowedValues} value={Number(value)} onChange={setValue} />
        ) : null}
      </div>
      {entry.control === 'multiselect' ? (
        <SpellLanguagesControl settingKey={entry.key} labelId={`${id}-label`} />
      ) : null}
      {entry.type === 'enum' ? (
        <div
          className={`settings-options settings-options-${entry.control}`}
          role="radiogroup"
          aria-labelledby={`${id}-label`}
        >
          {entry.options.map((opt) => (
            <OptionButton
              key={opt}
              entry={entry}
              option={opt}
              selected={value === opt}
              onSelect={() => setValue(opt)}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}

function SettingStepper({
  label,
  values,
  value,
  onChange
}: {
  label: string
  values: readonly number[]
  value: number
  onChange: (value: number) => void
}) {
  const index = values.indexOf(value)
  return (
    <div className="settings-row-control settings-options-segmented settings-stepper">
      <button
        type="button"
        className="settings-segment"
        aria-label={`Decrease ${label.toLowerCase()}`}
        disabled={index <= 0}
        onClick={() => onChange(values[index - 1])}
      >
        −
      </button>
      <output aria-label={label}>{value}</output>
      <button
        type="button"
        className="settings-segment"
        aria-label={`Increase ${label.toLowerCase()}`}
        disabled={index >= values.length - 1}
        onClick={() => onChange(values[index + 1])}
      >
        +
      </button>
    </div>
  )
}

function OptionButton({
  entry,
  option,
  selected,
  onSelect
}: {
  entry: SettingEntry
  option: string
  selected: boolean
  onSelect: () => void
}) {
  const label = entry.optionLabels?.[option] ?? option
  const common = { role: 'radio' as const, 'aria-checked': selected, onClick: onSelect, 'data-option': option }

  if (entry.control === 'dots') {
    return (
      <button {...common} aria-label={label} title={label} className={`settings-dot ${selected ? 'selected' : ''}`}>
        <span className="settings-dot-fill" style={{ background: ACCENT_DOTS[option] ?? 'var(--accent)' }} />
      </button>
    )
  }

  if (entry.control === 'cards') {
    const isFont = option in FONT_PREVIEWS
    return (
      <button {...common} className={`settings-card ${selected ? 'selected' : ''}`}>
        {isFont ? (
          <span className="settings-card-preview settings-card-font" style={{ fontFamily: FONT_PREVIEWS[option] }}>
            Aa
          </span>
        ) : (
          <span className="settings-card-preview settings-card-theme" aria-hidden="true" />
        )}
        <span className="settings-card-label">{label}</span>
      </button>
    )
  }

  return (
    <button {...common} className={`settings-segment ${selected ? 'selected' : ''}`}>
      {label}
    </button>
  )
}

type StorageStats = {
  notes: number
  folders: number
  attachments: number
  estimatedBytes: number
}

function stripPeriod(text: string): string {
  return text.replace(/[.\s]+$/, '')
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
