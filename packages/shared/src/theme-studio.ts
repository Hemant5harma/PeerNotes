import {
  accentNames,
  hasVariant,
  isThemeFamilyId,
  resolveVariant,
  resolveFamilyAccent,
  themeFamilies,
  themeFamilyIds,
  type ThemeVariant,
  type ThemeModeSetting,
  type AccentName
} from './palette'
import {
  customPalette,
  decodeTheme,
  encodeTheme,
  recordFor,
  generateSwatch,
  repair,
  issue,
  type PersonalTheme,
  type ThemeRecord,
  type WritingFont,
  type Swatch
} from './custom-theme'

export type Choice = { theme: string; mode: ThemeModeSetting; accent: AccentName; font: WritingFont }
type StudioState = Choice & {
  library: PersonalTheme[]
  draft: PersonalTheme | null
  editing: ThemeVariant
  expanded: boolean
  busy: boolean
  message: string
  undo: { previous: Choice; restore?: PersonalTheme } | null
}
type Rpc = <T>(method: string, params: object) => Promise<T>
export const accents = accentNames
export function preview(theme: string, mode: ThemeVariant, accent: AccentName) {
  const custom = decodeTheme(theme)
  if (custom) return { ...customPalette(custom[mode], mode), name: custom.name, locked: true, mode }
  const id = isThemeFamilyId(theme) ? theme : 'default'
  const variant = hasVariant(id, mode) ? mode : hasVariant(id, 'dark') ? 'dark' : 'light'
  return {
    t: resolveVariant(id, variant),
    a: resolveFamilyAccent(id, variant, accent),
    name: themeFamilies[id].label,
    locked: !!themeFamilies[id].accents,
    mode: variant
  }
}
export function featured(mode: ThemeVariant, expanded: boolean, selected: string) {
  const ids = mode === 'dark' ? ['default', 'harbour', 'dusk', 'oled'] : ['default', 'clay', 'paper', 'nord']
  if (isThemeFamilyId(selected)) ids.push(selected)
  if (expanded) ids.push(...themeFamilyIds)
  return [...new Set(ids)]
}
export function draftIssue(d: PersonalTheme) {
  if (!d.name.trim()) return 'Name your theme.'
  for (const m of ['light', 'dark'] as const) {
    const error = issue(d[m], m)
    if (error) return (m === 'light' ? 'Light' : 'Dark') + ' · ' + error
  }
  return ''
}
export function studioPreview(s: StudioState, system: ThemeVariant) {
  const mode = s.mode === 'system' ? system : s.mode
  const d = s.draft
  if (!d) return preview(s.theme, mode, s.accent)
  const swatch = d[s.editing]
  const safe = repair(swatch, s.editing)
  // Keep the actual draft visible even for low-contrast colours. Invalid
  // partial hex entries use a safe placeholder until the user finishes typing.
  const { t, a } = customPalette(safe, s.editing)
  for (const k of ['paper', 'paper2', 'ink', 'accent'] as const) {
    if (/^#[a-f0-9]{6}$/i.test(swatch[k])) {
      if (k === 'accent') a.accent = swatch[k]
      else t[k] = swatch[k]
    }
  }
  return { t, a, name: d.name, locked: true, mode: s.editing }
}
function fromRecord(r: ThemeRecord) {
  if (
    !r ||
    typeof r.name !== 'string' ||
    typeof r.colours !== 'string' ||
    typeof r.themeId !== 'string' ||
    typeof r.font !== 'string'
  )
    return null
  return decodeTheme(['custom', r.themeId, r.colours, r.font, r.name].join(':'))
}

export function preferenceChanges(choice: Choice, read: (key: string) => unknown) {
  return Object.entries({
    'appearance.theme': choice.theme,
    'appearance.mode': choice.mode,
    'appearance.accent': choice.accent,
    'appearance.writingFont': choice.font
  }).filter(([k, v]) => read(k) !== v)
}

// One editing session per mounted Appearance panel. No backend reads during
// startup, colour drags, or note editing. Only explicit actions persist.
export class ThemeStudio {
  state: StudioState
  private current: Choice
  private modified = new Set<string>()
  private rpc: Rpc
  private persist: (choice: Choice) => Promise<void>
  private notify: (state: StudioState) => void = () => {}
  constructor(current: Choice, rpc: Rpc, persist: (choice: Choice) => Promise<void>) {
    this.current = current
    this.rpc = rpc
    this.persist = persist
    this.state = {
      ...current,
      library: [],
      draft: null,
      editing: 'light',
      expanded: false,
      busy: false,
      message: '',
      undo: null
    }
  }
  connect(notify: (state: StudioState) => void) {
    this.notify = notify
    let active = true
    this.rpc<ThemeRecord[]>('themes.list', {})
      .then((rows) => {
        if (active && Array.isArray(rows)) {
          const incoming = rows.map(fromRecord).filter((v): v is PersonalTheme => !!v && !this.modified.has(v.themeId))
          const local = this.state.library.filter((v) => this.modified.has(v.themeId))
          this.patch({ library: [...local, ...incoming] })
        }
      })
      .catch(() => {
        if (active) this.patch({ message: 'Could not load My themes. Reopen Appearance to retry.' })
      })
    return () => {
      active = false
      this.notify = () => {}
    }
  }
  patch(change: Partial<StudioState>) {
    this.state = { ...this.state, ...change }
    this.notify(this.state)
  }
  select(theme: string) {
    const d = decodeTheme(theme)
    this.patch({ theme, font: d?.font ?? this.current.font, message: '', draft: null })
  }
  cancel() {
    this.patch({ ...this.current, draft: null, message: '' })
  }
  writingFontChanged(font: WritingFont) {
    if (font === this.current.font || this.state.busy) return
    this.current = { ...this.current, font }
    if (!this.state.draft && this.state.theme === this.current.theme) this.patch({ font })
  }
  start(mode: ThemeVariant, copy = true) {
    const { theme, accent, font } = this.state
    const custom = decodeTheme(theme)
    const swatch = (m: ThemeVariant): Swatch => {
      const { t, a, mode: variant } = preview(theme, m, accent)
      if (m !== variant) return generateSwatch(a.accent, m)
      return { paper: t.paper, paper2: t.paper2, ink: t.ink, accent: a.accent }
    }
    const name = preview(theme, mode, accent).name
    this.patch({
      editing: mode,
      draft: {
        name: copy ? (name + ' copy').slice(0, 36) : name,
        themeId: copy ? '' : (custom?.themeId ?? ''),
        font,
        light: swatch('light'),
        dark: swatch('dark')
      },
      message: ''
    })
  }
  edit(change: Partial<PersonalTheme>) {
    if (this.state.draft) this.patch({ draft: { ...this.state.draft, ...change } })
  }
  paint(change: Partial<Swatch>) {
    const { draft, editing } = this.state
    if (draft) this.edit({ [editing]: { ...draft[editing], ...change } })
  }
  generate(other = false) {
    const { draft, editing } = this.state
    if (!draft) return
    const mode = other ? (editing === 'dark' ? 'light' : 'dark') : editing
    this.edit({ [mode]: generateSwatch(draft[editing].accent, mode) })
    this.patch({ editing: mode })
  }
  private async run(action: () => Promise<void>) {
    if (this.state.busy) return
    this.patch({ busy: true, message: '' })
    try {
      await action()
    } catch {
      this.patch({ message: 'Could not save changes. Check your Personal space and try again.' })
    } finally {
      this.patch({ busy: false })
    }
  }
  private async save(d: PersonalTheme) {
    const record = recordFor(d)
    const { themeId } = await this.rpc<{ themeId: string }>('themes.save', record)
    const saved = fromRecord({ ...record, themeId })
    if (!saved) throw Error('Invalid theme response')
    this.modified.add(themeId)
    this.patch({ library: [saved, ...this.state.library.filter((item) => item.themeId !== themeId)] })
    return encodeTheme(saved)
  }
  private async commit(choice: Choice) {
    await this.persist(choice)
    this.current = choice
    this.patch({ ...choice, draft: null })
  }
  apply() {
    return this.run(async () => {
      const { theme, mode, accent, font, draft } = this.state
      if (draft && draftIssue(draft)) return
      const previous = this.current
      const restore = draft?.themeId ? this.state.library.find((item) => item.themeId === draft.themeId) : undefined
      await this.commit({ theme: draft ? await this.save(draft) : theme, mode, accent, font: draft?.font ?? font })
      this.patch({ undo: { previous, restore }, message: 'Theme applied.' })
    })
  }
  remove() {
    return this.run(async () => {
      const removed = decodeTheme(this.state.theme)
      if (!removed) return
      const previous = this.current
      await this.rpc('themes.remove', { themeId: removed.themeId })
      this.modified.add(removed.themeId)
      const library = this.state.library.filter((t) => t.themeId !== removed.themeId)
      if (decodeTheme(previous.theme)?.themeId === removed.themeId) await this.commit({ ...previous, theme: 'default' })
      this.patch({ ...this.current, library, undo: { previous, restore: removed }, message: 'Theme deleted.' })
    })
  }
  undo() {
    return this.run(async () => {
      const undo = this.state.undo
      if (!undo) return
      if (undo.restore) await this.save(undo.restore)
      await this.commit(undo.previous)
      this.patch({ message: 'Previous theme restored.', undo: null })
    })
  }
}
