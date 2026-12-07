// Name labels for remote live cursors (Google-Docs style).
//
// y-codemirror.next renders each remote caret as
//   <span class="cm-ySelectionCaret" style="background-color:C"><span class="cm-ySelectionInfo">NAME</span></span>
// and hides the label unless the caret is hovered (no hover on phones). This
// plugin shows a person's label briefly after they type.
//
// The y-codemirror DOM carries no client id, so labels are matched to awareness
// states by (name, colour). Clients sharing both are treated together.

import { ViewPlugin, type EditorView } from '@codemirror/view'
import type { Awareness } from 'y-protocols/awareness'

/** How long a remote label stays visible after that person's last change. */
export const LABEL_ACTIVE_MS = 3000

/** Class toggled on `.cm-ySelectionInfo` while its owner is active. */
export const LABEL_ON_CLASS = 'pn-label-on'
/** Class that flips the label below the caret (caret near the top edge). */
export const LABEL_BELOW_CLASS = 'pn-label-below'

interface AwarenessUser {
  name?: unknown
  color?: unknown
}

export function labelKey(name: string, color: string): string {
  return `${name}\u0000${color}`
}

/**
 * Pure decision logic. Given the awareness states, the time each remote client
 * last changed and `now`, return the set of active (name, colour) keys and the
 * time at which the earliest active label expires (null when none is active).
 * The local client is never included.
 */
export function computeActiveLabels(
  states: ReadonlyMap<number, unknown>,
  lastActive: ReadonlyMap<number, number>,
  localClientId: number,
  now: number,
  windowMs: number = LABEL_ACTIVE_MS,
  normalizeColor: (color: string) => string = (c) => c
): { active: Set<string>; nextExpiry: number | null } {
  const active = new Set<string>()
  let nextExpiry: number | null = null
  for (const [clientId, state] of states) {
    if (clientId === localClientId) continue
    const last = lastActive.get(clientId)
    if (last === undefined) continue
    const expiry = last + windowMs
    if (expiry <= now) continue
    const user = (state as { user?: AwarenessUser } | null | undefined)?.user
    if (!user || typeof user.name !== 'string' || typeof user.color !== 'string') continue
    active.add(labelKey(user.name, normalizeColor(user.color)))
    if (nextExpiry === null || expiry < nextExpiry) nextExpiry = expiry
  }
  return { active, nextExpiry }
}

/** Resolve a CSS colour to the browser's serialised form so awareness and DOM colours compare equal. */
function makeColorNormalizer(): (color: string) => string {
  if (typeof document === 'undefined') return (c) => c
  const probe = document.createElement('span')
  const cache = new Map<string, string>()
  return (color) => {
    const hit = cache.get(color)
    if (hit !== undefined) return hit
    probe.style.backgroundColor = ''
    probe.style.backgroundColor = color
    const out = probe.style.backgroundColor || color
    cache.set(color, out)
    return out
  }
}

export function presenceLabels(awareness: Awareness): ViewPlugin<{ destroy(): void }> {
  return ViewPlugin.fromClass(
    class {
      private readonly lastActive = new Map<number, number>()
      private readonly lastTyping = new Map<number, number>()
      private readonly normalize = makeColorNormalizer()
      private timer: ReturnType<typeof setTimeout> | null = null
      private disposed = false
      private readonly onChange: (change: { added: number[]; updated: number[]; removed: number[] }) => void

      private readonly view: EditorView

      constructor(view: EditorView) {
        this.view = view
        this.onChange = ({ added, updated, removed }) => {
          const now = Date.now()
          for (const id of [...added, ...updated]) {
            if (id === awareness.clientID) continue
            const state = awareness.getStates().get(id)
            const typing = state?.typing
            if (state?.cursor == null) this.lastActive.delete(id)
            // Use cursor movement as a fallback for older peers.
            else if (
              typing === undefined ||
              (typeof typing === 'number' && typing > 0 && typing !== this.lastTyping.get(id))
            ) {
              this.lastActive.set(id, now)
            }
            if (typeof typing === 'number') this.lastTyping.set(id, typing)
          }
          for (const id of removed) {
            this.lastActive.delete(id)
            this.lastTyping.delete(id)
          }
          this.schedule()
        }
        awareness.on('change', this.onChange)
      }

      update(): void {
        // yCollab may have rebuilt the caret widgets: re-apply classes.
        this.schedule()
      }

      destroy(): void {
        this.disposed = true
        awareness.off('change', this.onChange)
        if (this.timer !== null) clearTimeout(this.timer)
        this.timer = null
      }

      private schedule(): void {
        if (this.disposed) return
        this.view.requestMeasure({
          key: this,
          read: (view) => this.read(view),
          write: (result) => this.write(result)
        })
      }

      private read(view: EditorView): {
        entries: { info: HTMLElement; on: boolean; below: boolean }[]
        nextExpiry: number | null
      } {
        const now = Date.now()
        const { active, nextExpiry } = computeActiveLabels(
          awareness.getStates(),
          this.lastActive,
          awareness.clientID,
          now,
          LABEL_ACTIVE_MS,
          this.normalize
        )
        const scrollerTop = view.scrollDOM.getBoundingClientRect().top
        const entries: { info: HTMLElement; on: boolean; below: boolean }[] = []
        const carets = view.dom.querySelectorAll<HTMLElement>('.cm-ySelectionCaret')
        for (const caret of Array.from(carets)) {
          const info = caret.querySelector<HTMLElement>('.cm-ySelectionInfo')
          if (!info) continue
          const key = labelKey(info.textContent ?? '', this.normalize(caret.style.backgroundColor))
          const em = Number.parseFloat(getComputedStyle(caret).fontSize) || 16
          const below = caret.getBoundingClientRect().top - scrollerTop < em * 1.5
          entries.push({ info, on: active.has(key), below })
        }
        return { entries, nextExpiry }
      }

      private write(result: {
        entries: { info: HTMLElement; on: boolean; below: boolean }[]
        nextExpiry: number | null
      }): void {
        if (this.disposed) return
        for (const { info, on, below } of result.entries) {
          info.classList.toggle(LABEL_ON_CLASS, on)
          info.classList.toggle(LABEL_BELOW_CLASS, below)
        }
        if (this.timer !== null) {
          clearTimeout(this.timer)
          this.timer = null
        }
        if (result.nextExpiry !== null) {
          const delay = Math.max(0, result.nextExpiry - Date.now()) + 5
          this.timer = setTimeout(() => {
            this.timer = null
            this.schedule()
          }, delay)
        }
      }
    }
  )
}
