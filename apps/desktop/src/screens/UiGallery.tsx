// Hidden design-system gallery. Opened with the command
// "Open UI gallery" (ui.gallery) or at #/__ui. It renders every token and the
// shared building blocks in whatever theme and accent are active, with live
// WCAG contrast ratios read from the computed CSS variables.
import React, { useEffect, useState } from 'react'
import { Plus, Trash2, X } from 'lucide-react'
import { useToasts } from '../hooks/useToasts'
import { setSetting } from '../settings-store'
import { useSetting } from '../settings-runtime'
import { contrastRatio, deviceColorIds, accentNames, typeScale } from '@peernotes/shared/palette'
import './gallery.css'

const COLOR_TOKENS = [
  'paper',
  'paper-2',
  'paper-hover',
  'rule',
  'rule-strong',
  'ink',
  'ink-2',
  'ink-3',
  'accent',
  'selected',
  'danger',
  'warning',
  'success'
] as const

/** [foreground token, background token, minimum ratio, what it is] */
const PAIRS: [string, string, number, string][] = [
  ['ink', 'paper', 7, 'Body text'],
  ['ink-2', 'paper', 4.5, 'Secondary text'],
  ['ink-2', 'paper-2', 4.5, 'Secondary text on sidebar'],
  ['ink-3', 'paper', 3, 'Hints, timestamps'],
  ['accent', 'paper', 4.5, 'Links, focus'],
  ['on-accent', 'accent', 4.5, 'Primary button text'],
  ['ink', 'selected', 7, 'Selected row'],
  ['rule-strong', 'paper', 3, 'Control borders']
]

const THEME_LABELS: [string, string][] = [
  ['system', 'Match system'],
  ['light', 'Light'],
  ['dark', 'Dark'],
  ['high-contrast', 'High contrast']
]

function readVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim()
}

function ratio(fg: string, bg: string): number | null {
  const a = readVar(fg)
  const b = readVar(bg)
  if (!/^#[0-9a-fA-F]{6}$/.test(a) || !/^#[0-9a-fA-F]{6}$/.test(b)) return null
  return contrastRatio(a, b)
}

/** Re-render when the theme attribute or the OS colour scheme changes. */
function useThemeTick(): number {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const bump = () => setTick((n) => n + 1)
    const mo = new MutationObserver(bump)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent'] })
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', bump)
    return () => {
      mo.disconnect()
      mq.removeEventListener('change', bump)
    }
  }, [])
  return tick
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="gallery-section" aria-label={title}>
      <h2 className="gallery-h2">{title}</h2>
      {children}
    </section>
  )
}

export function UiGallery({ onClose }: { onClose: () => void }) {
  const tick = useThemeTick()
  const { add: addToast } = useToasts()
  const [theme] = useSetting<string>('appearance.theme')
  const [accent] = useSetting<string>('appearance.accent')
  const [mode, setMode] = useState<'live' | 'source' | 'reading'>('live')
  const [switchOn, setSwitchOn] = useState(true)

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  void tick
  const fmt = (r: number | null) => (r === null ? '-' : r.toFixed(1) + ':1')

  return (
    <div className="ui-gallery" role="region" aria-label="UI gallery">
      <header className="gallery-bar">
        <h1 className="gallery-title">UI gallery</h1>
        <div className="segmented" role="group" aria-label="Theme">
          {THEME_LABELS.map(([id, label]) => (
            <button
              key={id}
              className={`segmented-item ${theme === id ? 'active' : ''}`}
              aria-pressed={theme === id}
              onClick={() => {
                void setSetting('appearance.theme', id)
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="gallery-accents" role="group" aria-label="Accent">
          {accentNames.map((name) => (
            <button
              key={name}
              className={`settings-dot ${accent === name ? 'selected' : ''}`}
              aria-label={name}
              aria-pressed={accent === name}
              title={name}
              onClick={() => {
                void setSetting('appearance.accent', name)
              }}
            >
              <span className="settings-dot-fill" style={{ background: `var(--swatch-${name})` }} />
            </button>
          ))}
        </div>
        <button className="button-secondary gallery-close" onClick={onClose}>
          <X size={16} aria-hidden /> Close
        </button>
      </header>

      <div className="gallery-body">
        <Section title="Type scale">
          <div className="gallery-type">
            <div style={{ fontFamily: 'var(--pn-font)', fontSize: 'var(--text-title)', fontWeight: 600 }}>
              Note title {typeScale.title} px
            </div>
            <div style={{ fontFamily: 'var(--pn-font)', fontSize: 'var(--text-h1)', fontWeight: 600 }}>
              Heading 1 {typeScale.h1} px
            </div>
            <div style={{ fontFamily: 'var(--pn-font)', fontSize: 'var(--text-h2)', fontWeight: 600 }}>
              Heading 2 {typeScale.h2} px
            </div>
            <div style={{ fontFamily: 'var(--pn-font)', fontSize: 'var(--text-h3)', fontWeight: 600 }}>
              Heading 3 {typeScale.h3} px
            </div>
            <p
              style={{
                fontFamily: 'var(--pn-font)',
                fontSize: 'var(--text-body)',
                lineHeight: 1.65,
                maxWidth: '68ch',
                margin: 0
              }}
            >
              Body {typeScale.body} px at 1.65 in the writing face. नमस्ते दुनिया, यह देवनागरी की जाँच है.
            </p>
            <div style={{ fontSize: 'var(--text-ui)' }}>
              UI text {typeScale.ui} px at 1.4, Atkinson Hyperlegible Next
            </div>
            <div style={{ fontSize: 'var(--text-small)', color: 'var(--ink-3)' }}>
              Small {typeScale.small} px, timestamps and counts
            </div>
            <code style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>
              const source = &quot;JetBrains Mono&quot;
            </code>
          </div>
        </Section>

        <Section title="Colour tokens">
          <div className="gallery-swatches">
            {COLOR_TOKENS.map((name) => (
              <div key={name} className="gallery-swatch">
                <span className="gallery-chip" style={{ background: `var(--${name})` }} />
                <span className="gallery-swatch-name">--{name}</span>
                <span className="gallery-swatch-value">{readVar(name)}</span>
                {name.startsWith('ink') ||
                name === 'accent' ||
                name === 'danger' ||
                name === 'warning' ||
                name === 'success' ? (
                  <span className="gallery-swatch-ratio">{fmt(ratio(name, 'paper'))} on paper</span>
                ) : null}
              </div>
            ))}
          </div>
          <table className="gallery-table">
            <thead>
              <tr>
                <th>Pair</th>
                <th>Use</th>
                <th>Ratio</th>
                <th>Needs</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {PAIRS.map(([fg, bg, min, use]) => {
                const r = ratio(fg, bg)
                return (
                  <tr key={fg + bg}>
                    <td>
                      <span
                        className="gallery-sample-text"
                        style={{ color: `var(--${fg})`, background: `var(--${bg})` }}
                      >
                        Aa
                      </span>{' '}
                      {fg} on {bg}
                    </td>
                    <td>{use}</td>
                    <td>{fmt(r)}</td>
                    <td>{min}:1</td>
                    <td>{r !== null && r >= min ? 'Pass' : 'Fail'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </Section>

        <Section title="Device colours">
          <div className="gallery-devices">
            {deviceColorIds.map((id) => (
              <div key={id} className="gallery-device">
                <span className="gallery-dot" style={{ background: `var(--device-${id})` }} />
                <span>{id}</span>
                <span className="gallery-swatch-ratio">{fmt(ratio(`device-${id}`, 'paper'))}</span>
              </div>
            ))}
          </div>
          <p className="gallery-note">
            Laptop <span className="gallery-dot" style={{ background: 'var(--device-iris)' }} /> and Phone{' '}
            <span className="gallery-dot" style={{ background: 'var(--device-moss)' }} /> up to date
          </p>
        </Section>

        <Section title="Buttons">
          <div className="gallery-row">
            <button className="button-primary">
              <Plus size={16} aria-hidden /> New note
            </button>
            <button className="button-secondary">Cancel</button>
            <button className="button-ghost">Not now</button>
            <button className="button-danger">
              <Trash2 size={16} aria-hidden /> Delete
            </button>
            <button className="button-primary" disabled>
              Disabled
            </button>
          </div>
        </Section>

        <Section title="Inputs">
          <div className="gallery-row gallery-inputs">
            <input className="text-input" placeholder="Text input" aria-label="Text input" />
            <input className="search-input" placeholder="Search notes" aria-label="Search" />
            <select className="settings-select" aria-label="Select" defaultValue="a">
              <option value="a">Select</option>
              <option value="b">Another option</option>
            </select>
            <button
              role="switch"
              aria-checked={switchOn}
              aria-label="Switch"
              className={`settings-switch ${switchOn ? 'on' : ''}`}
              onClick={() => setSwitchOn((v) => !v)}
            >
              <span className="settings-switch-knob" />
            </button>
          </div>
          <textarea className="textarea-input" rows={2} placeholder="Text area" aria-label="Text area" />
        </Section>

        <Section title="Segmented control">
          <div className="gallery-row">
            <div className="segmented" role="group" aria-label="Editor mode">
              {(['live', 'source', 'reading'] as const).map((m) => (
                <button
                  key={m}
                  className={`segmented-item ${mode === m ? 'active' : ''}`}
                  aria-pressed={mode === m}
                  onClick={() => setMode(m)}
                >
                  {m.charAt(0).toUpperCase() + m.slice(1)}
                </button>
              ))}
            </div>
            <div className="segmented" role="group" aria-label="Disabled">
              <button className="segmented-item active" disabled>
                Live
              </button>
              <button className="segmented-item" disabled>
                Source
              </button>
              <button className="segmented-item" disabled>
                Reading
              </button>
            </div>
          </div>
        </Section>

        <Section title="Dialog">
          <div className="modal gallery-sample" role="group" aria-label="Dialog sample">
            <div className="modal-header">
              <h3 className="modal-title">Delete this note?</h3>
              <button className="modal-close button-ghost" aria-label="Close sample">
                ×
              </button>
            </div>
            <div className="modal-body">
              You can undo this for a few seconds. After that the note is in Recently deleted.
            </div>
            <div className="modal-actions">
              <button className="button-secondary">Cancel</button>
              <button className="button-danger">Delete</button>
            </div>
          </div>
        </Section>

        <Section title="Toasts">
          <div className="gallery-row">
            <div className="toast-item gallery-toast">
              <span className="toast-message">Note deleted</span>
              <div className="toast-actions">
                <button className="toast-action-button">Undo</button>
              </div>
            </div>
            <button
              className="button-secondary"
              onClick={() =>
                addToast({ message: 'Saved. This is a live toast.', action: { label: 'Undo', onClick: () => {} } })
              }
            >
              Show a toast
            </button>
          </div>
        </Section>

        <Section title="Note rows">
          <div className="gallery-rows" role="list">
            <button className="note-item selected" role="listitem">
              <div className="note-item-title">Groceries</div>
              <div className="note-item-preview">
                milk, eggs, bread, the good coffee from the market on Saturday and something else long enough to wrap to
                a second line
              </div>
              <div className="note-item-meta">2 min ago</div>
            </button>
            <button className="note-item" role="listitem">
              <div className="note-item-title">Trip to Jaipur</div>
              <div className="note-item-preview">Book the train, pack light, call Ravi about the hotel.</div>
              <div className="note-item-meta">Yesterday</div>
            </button>
            <button className="note-item" role="listitem">
              <div className="note-item-title">Untitled</div>
              <div className="note-item-preview empty">No text yet</div>
              <div className="note-item-meta">Last week</div>
            </button>
          </div>
        </Section>

        <Section title="Empty states">
          <div className="gallery-row gallery-empties">
            <div className="empty-state">No notes yet.</div>
            <div className="empty-state">Select a space to see notes.</div>
          </div>
        </Section>
      </div>
    </div>
  )
}
