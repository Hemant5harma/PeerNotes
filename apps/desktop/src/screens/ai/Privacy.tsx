import { createContext, useContext, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { LockKeyhole, LockKeyholeOpen } from 'lucide-react'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { call } from '../../api'
import { useBackendEvent } from '../../hooks/useBackendEvent'
import { useToasts } from '../../hooks/useToasts'

type Kind = 'note' | 'folder'
export type Marks = { notes: string[]; folders: string[]; blockedFolders: string[] }
type Item = { kind: Kind; id: string; parent?: string | null }
const Context = createContext<{ marks: Marks | null; toggle: (item: Item, value: boolean) => void } | null>(null)

export function PrivacyProvider({ spaceId, children }: { spaceId: string | null; children: ReactNode }) {
  const [data, setData] = useState<{ id: string; marks: Marks } | null>(null)
  const { add } = useToasts()
  const serial = useRef({ ticket: 0 }).current
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const refresh = useCallback(async () => {
    if (!spaceId) return
    const ticket = ++serial.ticket
    const marks = await call<Marks>('privacy.list', { spaceId }).catch(() => null)
    if (ticket === serial.ticket) setData(marks ? { id: spaceId, marks } : null)
  }, [spaceId, serial])
  useEffect(() => {
    void refresh()
    return () => {
      serial.ticket++
      clearTimeout(timer.current)
      timer.current = undefined
    }
  }, [refresh, serial])
  useBackendEvent('space.changed', () => {
    if (!timer.current)
      timer.current = setTimeout(() => {
        timer.current = undefined
        void refresh()
      }, 400)
  })
  async function toggle({ id, kind }: Item, value: boolean) {
    try {
      await call('privacy.set', { spaceId, kind, id, private: value })
      await refresh()
      add({
        message: value
          ? 'Private from AI on this account. Sharing with people is unchanged.'
          : 'AI access follows your assistant permissions again.'
      })
    } catch {
      add({ message: 'Could not update AI privacy. Try again.' })
    }
  }
  return (
    <Context.Provider value={{ marks: data?.id === spaceId ? (data?.marks ?? null) : null, toggle }}>
      {children}
    </Context.Provider>
  )
}

function useMark(item: Item) {
  const context = useContext(Context)
  const marks = context?.marks
  const direct = !!marks?.[item.kind === 'note' ? 'notes' : 'folders'].includes(item.id)
  const inherited = !!item.parent && !!marks?.blockedFolders.includes(item.parent)
  return { direct, inherited, context }
}

export function PrivacyIcon(props: Item) {
  const { direct, inherited } = useMark(props)
  return direct || inherited ? (
    <span className="ai-lock" title={inherited ? 'Private from AI through its folder' : 'Private from AI'}>
      <LockKeyhole size={13} aria-label="Private from AI" />
    </span>
  ) : null
}

export function PrivacyItem(props: Item) {
  const { context, direct, inherited } = useMark(props)
  return (
    <ContextMenu.Item
      className="context-menu-item"
      disabled={!context?.marks || inherited}
      onSelect={() => context?.toggle(props, !direct)}
    >
      {direct && !inherited ? <LockKeyholeOpen size={14} /> : <LockKeyhole size={14} />}
      {!context?.marks
        ? 'AI privacy unavailable'
        : inherited
          ? 'Private from AI through folder'
          : direct
            ? 'Remove AI privacy'
            : 'Make private from AI'}
    </ContextMenu.Item>
  )
}
