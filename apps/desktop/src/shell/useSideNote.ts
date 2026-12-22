// The note in the right-hand pane of a joined tab. App.tsx owns the main
// editor; this hook owns everything the second note
// needs (load, title, editor, mode, live updates). Both save through the same
// per-note SaveQueue.

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import * as Y from 'yjs'
import * as b4a from 'b4a'
import type { EditorContext } from '@peernotes/editor'
import { ApiError, call, onEvent } from '../api'
import type { NoteEditorHandle, NoteWritingStats } from '../components/NoteEditor'
import { userMessage } from '../labels'
import type { Note } from '../types'
import { rememberEditing, toggleMode } from './mode'
import type { EditorMode, SaveStatus } from './types'

interface SideNoteOptions {
  spaceId: string | null
  /** Null when the right half of a joined tab is hidden. */
  noteId: string | null
  openIn: EditorMode
  save: (spaceId: string, noteId: string, update: string) => Promise<void>
  /** Body updates of a note the backend has not acknowledged yet. */
  unsavedUpdates: (spaceId: string, noteId: string) => string[]
  onEdit: (spaceId: string, noteId: string) => void
  onRenamed: (spaceId: string) => void
  onError: (message: string) => void
  /** The note was deleted or cannot be read. */
  onGone: (spaceId: string, noteId: string) => void
}

type TitleEdit = { spaceId: string; noteId: string; name: string; failed: boolean }

export function useSideNote(options: SideNoteOptions) {
  const { spaceId, noteId, openIn } = options
  const optionsRef = useRef(options)
  optionsRef.current = options

  const [loaded, setLoaded] = useState<{ spaceId: string; note: Note } | null>(null)
  const [title, setTitle] = useState('')
  const [titleStatus, setTitleStatus] = useState<SaveStatus>('clean')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [mode, setMode] = useState<EditorMode>(openIn)
  const [context, setContext] = useState<EditorContext | null>(null)
  const [writingStats, setWritingStats] = useState<NoteWritingStats | null>(null)
  const editorRef = useRef<NoteEditorHandle | null>(null)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const titleDrafts = useRef(new Map<string, TitleEdit>())
  const titleTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const renames = useRef(new Map<string, Promise<void>>())
  const savingTitles = useRef(new Set<string>())
  const refreshRequest = useRef(0)
  const invalidateRefresh = useCallback(() => ++refreshRequest.current, [])
  const lastEditingRef = useRef<'live' | 'source'>('live')
  lastEditingRef.current = rememberEditing(mode, lastEditingRef.current)
  // Updates to re-apply on top of a running reload, or null.
  const reloadRef = useRef<string[] | null>(null)
  const reloadEpochRef = useRef(0)

  const note = loaded && loaded.spaceId === spaceId && loaded.note.noteId === noteId ? loaded.note : null

  const refresh = useCallback(async () => {
    const { spaceId, noteId, unsavedUpdates } = optionsRef.current
    if (!spaceId || !noteId) return
    const request = ++refreshRequest.current
    const current = () =>
      request === refreshRequest.current &&
      optionsRef.current.spaceId === spaceId &&
      optionsRef.current.noteId === noteId
    const pending = unsavedUpdates(spaceId, noteId)
    setLoadError(null)
    try {
      const next = await call<Note>('notes.get', { spaceId, noteId })
      if (!current()) return
      if (next.deleted) {
        optionsRef.current.onGone(spaceId, noteId)
        return
      }
      pending.push(...unsavedUpdates(spaceId, noteId))
      if (pending.length) {
        const updates = next.ydoc ? [next.ydoc, ...pending] : pending
        next.ydoc = b4a.toString(Y.mergeUpdates(updates.map((u) => b4a.from(u, 'base64'))), 'base64')
      }
      setLoaded({ spaceId, note: next })
      setTitle(titleDrafts.current.get(spaceId + ':' + noteId)?.name ?? next.name)
    } catch (e) {
      if (!current()) return
      if (e instanceof ApiError && e.code === 'NOT_FOUND') optionsRef.current.onGone(spaceId, noteId)
      else setLoadError(userMessage(e))
    }
  }, [])

  const updateTitleStatus = useCallback(() => {
    const drafts = [...titleDrafts.current.values()]
    setTitleStatus(
      drafts.some((edit) => edit.failed)
        ? 'error'
        : savingTitles.current.size
          ? 'saving'
          : drafts.length
            ? 'dirty'
            : 'clean'
    )
  }, [])

  const clearTitleTimer = useCallback((key: string) => {
    clearTimeout(titleTimers.current.get(key))
    titleTimers.current.delete(key)
  }, [])

  const titleRenamed = useCallback(
    (edit: Omit<TitleEdit, 'failed'>) => {
      const { spaceId, noteId, name } = edit
      if (optionsRef.current.spaceId !== spaceId || optionsRef.current.noteId !== noteId) return
      invalidateRefresh()
      setLoaded((prev) =>
        prev?.spaceId === spaceId && prev.note.noteId === noteId ? { spaceId, note: { ...prev.note, name } } : prev
      )
      setTitle(titleDrafts.current.get(spaceId + ':' + noteId)?.name ?? name)
      void refresh()
    },
    [refresh, invalidateRefresh]
  )

  const saveTitle = useCallback(
    async function saveTitle(key: string) {
      clearTitleTimer(key)
      const running = renames.current.get(key)
      if (running) {
        try {
          await running
        } catch {
          await saveTitle(key)
          return
        }
        // Typed while the other save was running.
        if (titleDrafts.current.get(key)?.failed === false) await saveTitle(key)
        return
      }
      if (!titleDrafts.current.has(key)) return
      const save = async () => {
        let edit = titleDrafts.current.get(key)
        while (edit) {
          const { spaceId, noteId, name } = edit
          edit.failed = false
          updateTitleStatus()
          try {
            await call('notes.rename', { spaceId, noteId, name })
            if (titleDrafts.current.get(key) === edit) titleDrafts.current.delete(key)
            titleRenamed(edit)
            optionsRef.current.onRenamed(spaceId)
          } catch (e) {
            // A deleted note has no title to save; keeping the draft would show "not saved" forever.
            if (e instanceof ApiError && e.code === 'NOT_FOUND') {
              titleDrafts.current.delete(key)
              break
            }
            edit.failed = true
            if (titleDrafts.current.get(key) === edit) break
          }
          edit = titleDrafts.current.get(key)
        }
      }
      savingTitles.current.add(key)
      const pending = save()
      renames.current.set(key, pending)
      try {
        await pending
      } finally {
        if (renames.current.get(key) === pending) renames.current.delete(key)
        savingTitles.current.delete(key)
        updateTitleStatus()
      }
    },
    [clearTitleTimer, titleRenamed, updateTitleStatus]
  )

  const renameElsewhere = useCallback(
    async (spaceId: string, noteId: string, name: string) => {
      const key = spaceId + ':' + noteId
      const previous = renames.current.get(key)
      const draft = titleDrafts.current.get(key)
      const pending = (async () => {
        await previous?.catch(() => {})
        await call('notes.rename', { spaceId, noteId, name })
        if (titleDrafts.current.get(key) === draft) {
          clearTitleTimer(key)
          titleDrafts.current.delete(key)
        }
        titleRenamed({ spaceId, noteId, name })
        updateTitleStatus()
      })()
      renames.current.set(key, pending)
      try {
        await pending
      } finally {
        if (renames.current.get(key) === pending) renames.current.delete(key)
      }
    },
    [clearTitleTimer, titleRenamed, updateTitleStatus]
  )

  /** Takes over a title the left pane could not save, and tries once more. */
  const keepTitle = useCallback(
    (spaceId: string, noteId: string, name: string) => {
      const key = spaceId + ':' + noteId
      titleDrafts.current.set(key, { spaceId, noteId, name, failed: false })
      void saveTitle(key)
    },
    [saveTitle]
  )

  const unsavedTitle = useCallback(
    (spaceId: string, noteId: string) => titleDrafts.current.get(spaceId + ':' + noteId)?.name,
    []
  )

  /** The left pane is typing a newer title for this note. */
  const takeTitle = useCallback(
    (spaceId: string, noteId: string) => {
      if (titleDrafts.current.delete(spaceId + ':' + noteId)) updateTitleStatus()
    },
    [updateTitleStatus]
  )

  const hasUnsavedTitles = useCallback(() => titleDrafts.current.size > 0, [])

  const onTitleChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (!spaceId || !note) return
    optionsRef.current.onEdit(spaceId, note.noteId)
    const key = spaceId + ':' + note.noteId
    setTitle(e.target.value)
    titleDrafts.current.set(key, { spaceId, noteId: note.noteId, name: e.target.value, failed: false })
    updateTitleStatus()
    clearTitleTimer(key)
    titleTimers.current.set(
      key,
      setTimeout(() => void saveTitle(key), 400)
    )
  }

  useEffect(() => {
    if (!spaceId || !noteId) return
    const timers = titleTimers.current
    setMode(optionsRef.current.openIn)
    void refresh()
    return () => {
      invalidateRefresh()
      reloadRef.current = null
      setLoaded(null)
      setLoadError(null)
      const key = spaceId + ':' + noteId
      if (timers.has(key)) void saveTitle(key)
    }
  }, [spaceId, noteId, refresh, saveTitle, invalidateRefresh])

  const onBodyUpdate = useCallback((update: string, noteId: string, boundSpaceId?: string) => {
    if (!boundSpaceId) return
    optionsRef.current.onEdit(boundSpaceId, noteId)
    reloadRef.current?.push(update)
    return optionsRef.current.save(boundSpaceId, noteId, update)
  }, [])

  // Remote edits, full reloads and a poll for missed events, as App.tsx does for the left pane.
  useEffect(() => {
    if (!spaceId || !noteId) return
    let cancelled = false
    let polling = false
    const bound = () => {
      const editor = editorRef.current
      return editor?.spaceId === spaceId && editor.noteId === noteId ? editor : null
    }

    async function reload() {
      const editor = bound()
      if (!editor) return
      reloadEpochRef.current += 1
      // A second reload keeps the edits saved during the first one.
      const updates = [...optionsRef.current.unsavedUpdates(spaceId!, noteId!), ...(reloadRef.current ?? [])]
      reloadRef.current = updates
      try {
        const { update } = await call<{ update: string }>('notes.diff', { spaceId, noteId, stateVector: 'AA==' })
        if (cancelled || reloadRef.current !== updates || bound() !== editor) return
        if (update) editor.reload(update, updates)
      } catch (e) {
        if (!cancelled && reloadRef.current === updates) optionsRef.current.onError(userMessage(e))
      } finally {
        if (reloadRef.current === updates) reloadRef.current = null
      }
    }

    const off = onEvent((name, data) => {
      const d = data as { spaceId?: string; noteId?: string; noteIds?: string[]; update?: string } | undefined
      if (d?.spaceId !== spaceId) return
      if (name === 'note.remoteUpdate' && d.noteId === noteId && d.update && !reloadRef.current) {
        bound()?.applyRemoteUpdate(d.update)
      } else if (name === 'note.reload' && (!d.noteIds || d.noteIds.includes(noteId))) {
        void reload()
      }
    })

    const interval = setInterval(async () => {
      const editor = bound()
      const stateVector = editor?.encodeStateVector()
      if (!editor || !stateVector || reloadRef.current || polling) return
      const epoch = reloadEpochRef.current
      polling = true
      try {
        const { update } = await call<{ update: string }>('notes.diff', { spaceId, noteId, stateVector })
        if (!cancelled && bound() === editor && reloadEpochRef.current === epoch && update)
          editor.applyRemoteUpdate(update)
      } catch {
        // Ignore intermittent poll failures.
      } finally {
        polling = false
      }
    }, 5000)

    return () => {
      cancelled = true
      off()
      clearInterval(interval)
    }
  }, [spaceId, noteId])

  /** Hand pending edits to the save queue; the caller waits for the queue itself. */
  const flush = useCallback(async () => {
    editorRef.current?.flush()
    await Promise.all(
      [...titleDrafts.current.keys()].map(async (key) => {
        await renames.current.get(key)?.catch(() => {})
        await saveTitle(key)
      })
    )
  }, [saveTitle])

  const onToggleMode = useCallback(() => setMode((m) => toggleMode(m, lastEditingRef.current)), [])

  return {
    note,
    title,
    titleInputRef,
    editorRef,
    mode,
    setMode,
    onToggleMode,
    context,
    setContext,
    writingStats,
    setWritingStats,
    onTitleChange,
    flushTitle: () => spaceId && noteId && saveTitle(spaceId + ':' + noteId),
    renameElsewhere,
    keepTitle,
    unsavedTitle,
    takeTitle,
    hasUnsavedTitles,
    titleStatus,
    loadError,
    onBodyUpdate,
    flush,
    refresh
  }
}
