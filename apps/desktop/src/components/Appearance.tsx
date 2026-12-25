import React, { useEffect, useState, useSyncExternalStore } from 'react'
import { Check, Monitor, Moon, Plus, Sun, ArrowLeft, Copy, Folder, Pencil, Trash2, RotateCcw } from 'lucide-react'
import { settingsFor, type SettingEntry } from '@peernotes/shared/settings'
import { themeModeSettings, resolveFamilyAccent, type ThemeVariant } from '@peernotes/shared/palette'
import { colourFields, decodeTheme, encodeTheme, fieldLabels, isColour, repair } from '@peernotes/shared/custom-theme'
import {
  ThemeStudio,
  accents,
  featured,
  preview,
  studioPreview,
  draftIssue,
  preferenceChanges,
  type Choice
} from '@peernotes/shared/theme-studio'
import { call } from '../api'
import { getSetting, resetSettings, setSetting } from '../settings-store'
import { useSetting } from '../settings-runtime'
import type { LayoutMode } from '../shell/layout'
import { run } from '../commands'
import './appearance.css'

const system = window.matchMedia('(prefers-color-scheme: dark)')
const followSystem = (listener: () => void) => {
  system.addEventListener('change', listener)
  return () => system.removeEventListener('change', listener)
}
const themeKeys = ['appearance.theme', 'appearance.mode', 'appearance.accent']
const tabs = ['Themes', 'Writing', 'Layout', 'Motion'] as const
const modes = { system: Monitor, light: Sun, dark: Moon }
const fonts = { serif: 'Serif', sans: 'Sans', mono: 'Mono' }
const labels = { teal: 'Teal', iris: 'Iris', plum: 'Plum', graphite: 'Graphite' }
const category = settingsFor('desktop').filter((e) => e.category === 'Appearance')
async function persist(c: Choice) {
  await Promise.all(preferenceChanges(c, getSetting).map(([k, v]) => setSetting(k, v)))
}

export default function Appearance({
  rows,
  layout,
  searching,
  renderRow
}: {
  rows: SettingEntry[]
  layout: LayoutMode
  searching: boolean
  renderRow: (e: SettingEntry) => React.ReactNode
}) {
  const [tab, chooseTab] = useState<(typeof tabs)[number]>('Themes')
  const [version, refresh] = useState(0)
  const [font] = useSetting<Choice['font']>('appearance.writingFont')
  const showThemes = searching ? rows.some((e) => themeKeys.includes(e.key)) : tab === 'Themes'
  return (
    <section aria-label="Appearance" className="studio">
      <header className="studio-row">
        <h2>Appearance</h2>
        <button
          className="button-ghost"
          onClick={async () => {
            await resetSettings(category.map((e) => e.key))
            refresh((n) => n + 1)
          }}
        >
          <RotateCcw size={14} /> Reset to default
        </button>
      </header>
      {!searching && (
        <div className="studio-tabs">
          {tabs.map((t) => (
            <button key={t} aria-pressed={tab === t} onClick={() => chooseTab(t)}>
              {t}
            </button>
          ))}
        </div>
      )}
      {(!searching || showThemes) && <ThemePanel key={version} font={font} visible={showThemes} />}
      {rows
        .filter(
          (e) =>
            !themeKeys.includes(e.key) &&
            (searching || (e.key === 'appearance.reduceMotion' ? tab === 'Motion' : tab === 'Writing'))
        )
        .map(renderRow)}
      {!searching && tab === 'Layout' && (
        <div className="studio-row">
          <h3>Workspace</h3>
          <div className="studio-segments">
            {(['three', 'two', 'focus'] as const).map((v) => (
              <button
                key={v}
                aria-pressed={v === layout}
                onClick={() => {
                  if (layout !== v) run(`layout.${v}`)
                }}
              >
                {{ three: 'Three panes', two: 'Two panes', focus: 'Focus' }[v]}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

function ThemePanel({ font, visible }: { font: Choice['font']; visible: boolean }) {
  const [detailed, setDetailed] = useState(false)
  const [studio] = useState(
    () =>
      new ThemeStudio(
        {
          font,
          theme: getSetting('appearance.theme'),
          mode: getSetting('appearance.mode'),
          accent: getSetting('appearance.accent')
        },
        call,
        persist
      )
  )
  const [s, set] = useState(studio.state)
  useEffect(() => studio.connect(set), [studio])
  useEffect(() => studio.writingFontChanged(font), [studio, font])
  const dark = useSyncExternalStore(followSystem, () => system.matches)
  // Keep the draft and undo history when visiting the other Appearance tabs.
  if (!visible) return null
  const os = dark ? 'dark' : 'light'
  const mode = s.mode === 'system' ? os : s.mode
  const p = studioPreview(s, os)
  const custom = decodeTheme(s.theme)
  const d = s.draft
  const problem = d ? draftIssue(d) : ''
  const ids = featured(mode, s.expanded, s.theme)
  const saved = s.library.map(encodeTheme)
  if (custom && !saved.includes(s.theme)) saved.push(s.theme)
  const card = (id: string) => {
    const { t, a, name, mode: variant } = preview(id, mode, s.accent)
    const active = s.theme === id
    return (
      <button
        key={id}
        className="studio-card"
        aria-label={name + (variant !== mode ? ' · Dark only' : '')}
        aria-pressed={active}
        onClick={() => studio.select(id)}
      >
        <span className="studio-mini" style={{ background: t.paper, color: t.ink }}>
          <span style={{ background: t.paper2 }}>
            <Folder size={14} />
            <i style={{ background: a.selected, borderLeft: '3px solid ' + a.accent }} />
          </span>
          <span>
            <strong>Aa</strong>
            <i style={{ background: t.ink2 }} />
            <i style={{ background: a.accent }} />
          </span>
          {active && (
            <b>
              <Check size={13} />
            </b>
          )}
        </span>
        <span className="studio-card-title">
          {name}
          {variant !== mode ? ' · Dark only' : ''}
        </span>
      </button>
    )
  }
  const variantButtons = (['light', 'dark'] as ThemeVariant[]).map((v) => (
    <button key={v} aria-pressed={s.editing === v} onClick={() => studio.patch({ editing: v })}>
      {v === 'light' ? 'Light' : 'Dark'}
    </button>
  ))
  return (
    <fieldset className="studio-form" disabled={s.busy}>
      {d ? (
        <div className="studio-row">
          <button className="button-ghost" onClick={() => studio.cancel()}>
            <ArrowLeft size={16} /> Themes
          </button>
          <h3>{d.themeId ? 'Edit theme' : 'Create theme'}</h3>
        </div>
      ) : (
        <div className="studio-row">
          <div className="studio-segments" aria-label="Mode">
            {themeModeSettings.map((m) => {
              const Icon = modes[m]
              return (
                <button key={m} aria-pressed={s.mode === m} onClick={() => studio.patch({ mode: m })}>
                  <Icon size={15} />
                  {{ system: 'System', light: 'Light', dark: 'Dark' }[m]}
                </button>
              )
            })}
          </div>
          <button className="button-primary" onClick={() => studio.start(p.mode)}>
            <Plus size={16} /> Create theme
          </button>
        </div>
      )}
      <div className="studio-columns">
        {d ? (
          <div className="studio-controls">
            <label>
              Theme name
              <input maxLength={36} value={d.name} onChange={(e) => studio.edit({ name: e.target.value })} />
            </label>
            <div className="studio-row">
              <h3>Edit colours</h3>
              <div className="studio-segments">{variantButtons}</div>
            </div>
            {colourFields.map((k) => {
              const hex = d[s.editing][k]
              return (
                <div key={k} className="studio-row">
                  <label htmlFor={'hex-' + k}>{fieldLabels[k]}</label>
                  <div className="studio-colour">
                    <input
                      type="color"
                      aria-label={'Pick ' + fieldLabels[k]}
                      value={isColour(hex) ? hex : p.t.paper}
                      onChange={(e) => studio.paint({ [k]: e.target.value })}
                    />
                    <input
                      id={'hex-' + k}
                      maxLength={7}
                      value={hex}
                      aria-invalid={!isColour(hex)}
                      onChange={(e) => studio.paint({ [k]: e.target.value })}
                    />
                  </div>
                </div>
              )
            })}
            <div className="studio-row">
              <button className="button-ghost" onClick={() => studio.generate()}>
                Build from accent
              </button>
              <button className="button-ghost" onClick={() => studio.generate(true)}>
                Generate {s.editing === 'light' ? 'dark' : 'light'} colours
              </button>
            </div>
            <label>
              Writing font
              <select value={d.font} onChange={(e) => studio.edit({ font: e.target.value as Choice['font'] })}>
                {Object.entries(fonts).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : (
          <div>
            <div className="studio-row">
              <h3>{s.expanded ? 'All themes' : 'Featured'}</h3>
              <button className="button-ghost" onClick={() => studio.patch({ expanded: !s.expanded })}>
                {s.expanded ? 'Show fewer' : 'See all'}
              </button>
            </div>
            <div className="studio-grid">{ids.map(card)}</div>
            {!ids.includes('high-contrast') && (
              <button className="studio-link" onClick={() => studio.select('high-contrast')}>
                High contrast
              </button>
            )}
            {!!saved.length && (
              <>
                <h3>My themes</h3>
                <div className="studio-grid">{saved.map(card)}</div>
              </>
            )}
          </div>
        )}
        <div className="studio-preview">
          <div className="studio-row">
            <h3>Live preview</h3>
            <button className="studio-link" aria-pressed={detailed} onClick={() => setDetailed(!detailed)}>
              {detailed ? 'Show note' : 'Show code & table'}
            </button>
            <span>{p.mode === 'light' ? 'Light' : 'Dark'}</span>
          </div>
          <div
            className="studio-sample"
            style={{ background: p.t.paper, color: p.t.ink, fontFamily: 'var(--font-' + (d?.font ?? s.font) + ')' }}
          >
            <aside style={{ background: p.t.paper2 }}>
              <Folder size={16} />
              <span style={{ background: p.a.selected, color: p.a.accent }}>Aa</span>
            </aside>
            <div>
              <strong>Trip to Lisbon</strong>
              {detailed ? (
                <>
                  <p>
                    Meet at <mark style={{ color: p.t.ink, background: p.a.selected }}>Cais do Sodré</mark>.
                  </p>
                  <code style={{ background: p.t.paper2, color: p.a.accent }}>route = "Cacilhas"</code>
                  <table style={{ borderColor: p.t.rule }}>
                    <thead style={{ color: p.t.ink2 }}>
                      <tr>
                        <th>Ferry</th>
                        <th>Departure</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>Outbound</td>
                        <td>09:20</td>
                      </tr>
                      <tr>
                        <td>Return</td>
                        <td>17:45</td>
                      </tr>
                    </tbody>
                  </table>
                </>
              ) : (
                <>
                  <p>Take the first ferry to Cacilhas, then walk along the river.</p>
                  <u style={{ color: p.a.accent }}>Ferry timetable</u>
                  <h4>Saturday</h4>
                  <div>
                    <Check size={15} style={{ background: p.a.accent, color: p.a.onAccent }} /> <s>Book the train</s>
                  </div>
                  <div>
                    <i style={{ borderColor: p.t.ruleStrong }} /> Pack the map
                  </div>
                </>
              )}
            </div>
          </div>
          {d ? (
            <div
              role="status"
              className="studio-feedback"
              style={{ color: problem ? 'var(--danger)' : 'var(--success)' }}
            >
              {problem || '✓ Contrast checks passed'}
              {problem && d.name.trim() && (
                <button
                  className="button-secondary"
                  onClick={() => studio.edit({ light: repair(d.light, 'light'), dark: repair(d.dark, 'dark') })}
                >
                  Fix contrast
                </button>
              )}
            </div>
          ) : (
            <>
              {p.locked ? (
                <p>{p.name} uses its own accent.</p>
              ) : (
                <div className="studio-row">
                  <h3>Accent</h3>
                  <div className="studio-dots">
                    {accents.map((a) => (
                      <button
                        key={a}
                        aria-label={labels[a]}
                        title={labels[a]}
                        aria-pressed={a === s.accent}
                        onClick={() => studio.patch({ accent: a })}
                        style={{
                          background: resolveFamilyAccent('default', mode, a).accent,
                          color: resolveFamilyAccent('default', mode, a).onAccent
                        }}
                      >
                        {s.accent === a && <Check size={16} />}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {custom && (
                <div className="studio-row">
                  <button className="button-ghost" onClick={() => studio.start(mode, false)}>
                    <Pencil size={14} /> Edit
                  </button>
                  <button className="button-ghost" onClick={() => studio.start(mode)}>
                    <Copy size={14} /> Duplicate
                  </button>
                  <button className="button-danger" onClick={() => void studio.remove()}>
                    <Trash2 size={14} /> Delete
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      <footer className="studio-row">
        <div role="status">
          {s.message}{' '}
          {s.undo && (
            <button className="studio-link" onClick={() => void studio.undo()}>
              Undo
            </button>
          )}
        </div>
        <div>
          <button className="button-ghost" onClick={() => studio.cancel()}>
            Cancel
          </button>
          <button className="button-primary" disabled={!!problem} onClick={() => void studio.apply()}>
            {s.busy ? 'Saving…' : d ? 'Save & apply' : 'Apply theme'}
          </button>
        </div>
      </footer>
    </fieldset>
  )
}
