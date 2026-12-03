import React, { useEffect, useMemo, useState } from 'react'
import { call } from '../api'
import { useSetting } from '../settings-runtime'

interface SpellLanguages {
  available: string[]
  managedByOs: boolean
  systemDefault: string[] | null
}

/** "en-GB" -> "English (United Kingdom)"; the code itself when the runtime has no name for it. */
export function spellLanguageName(code: string, locale?: string): string {
  try {
    const names = new Intl.DisplayNames(locale === undefined ? undefined : [locale], { type: 'language' })
    return names.of(code) ?? code
  } catch {
    return code
  }
}

/**
 * Multi-select for editor.spellLanguages: one checkbox per language the
 * spell checker offers on this machine (from the main process). An empty
 * selection means "System language". On macOS the OS owns the choice, so the
 * list is replaced by a read-only note.
 */
export function SpellLanguagesControl({ settingKey, labelId }: { settingKey: string; labelId: string }) {
  const [value, setValue] = useSetting<string[]>(settingKey)
  const [info, setInfo] = useState<SpellLanguages | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    call<SpellLanguages>('spell.languages')
      .then((res) => {
        if (alive) setInfo(res)
      })
      .catch(() => {
        if (alive) setFailed(true)
      })
    return () => {
      alive = false
    }
  }, [])

  const selected = Array.isArray(value) ? value : []
  const options = useMemo(() => {
    const list = (info?.available ?? []).map((code) => ({ code, name: spellLanguageName(code) }))
    return list.sort((a, b) => a.name.localeCompare(b.name))
  }, [info])

  if (info?.managedByOs === true) {
    return <p className="settings-spell-note">Managed by macOS</p>
  }
  if (failed) return <p className="settings-spell-note">Spelling languages are unavailable.</p>
  if (info === null) return null

  const toggle = (code: string) => {
    void setValue(selected.includes(code) ? selected.filter((c) => c !== code) : [...selected, code])
  }

  return (
    <div className="settings-spell-list" role="group" aria-labelledby={labelId}>
      <label className="settings-spell-item">
        <input
          type="checkbox"
          checked={selected.length === 0}
          onChange={() => {
            void setValue([])
          }}
        />
        <span>System language</span>
      </label>
      {options.map(({ code, name }) => (
        <label key={code} className="settings-spell-item">
          <input type="checkbox" checked={selected.includes(code)} onChange={() => toggle(code)} />
          <span>{name}</span>
        </label>
      ))}
    </div>
  )
}
