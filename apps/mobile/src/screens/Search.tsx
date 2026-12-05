import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, FlatList, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { call } from '../api'
import { formatRelativeTime } from '../format'
import { useNav } from '../nav'
import { getLastSearchQuery, setLastSearchQuery } from '../screenMemory'
import { useTheme } from '../theme'
import type { NoteSummary, Space } from '../types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type SearchProps = Record<string, unknown>

type ResultRow = {
  noteId: string
  name: string
  updatedAt: number
  spaceId: string
  spaceName: string
}

const DEBOUNCE_MS = 350
const pendingQueries = new Map<string, Promise<{ noteIds: string[] }>>()

function personalFirst(a: Space, b: Space): number {
  if (a.kind === 'personal' && b.kind !== 'personal') return -1
  if (b.kind === 'personal' && a.kind !== 'personal') return 1
  return a.name.localeCompare(b.name)
}

// Search each space and join ranked note ids to its note summaries.
export default function Search(_props: SearchProps) {
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles()

  const [spaces, setSpaces] = useState<Space[]>([])
  // The screen unmounts when a result is opened (App.tsx renders only the top
  // route), so the query lives in screenMemory and survives the return.
  // Keep the input identity distinct even if batched edits return to the same text.
  const [input, setInput] = useState(() => ({ text: getLastSearchQuery() }))
  const query = input.text
  // Focus the field only on a fresh search: coming back to a restored query
  // with the keyboard popping up would be jarring.
  const [autoFocus] = useState(() => getLastSearchQuery() === '')
  const [results, setResults] = useState<ResultRow[]>([])
  const [searching, setSearching] = useState(false)

  // Dropped-query guard: a slower, older search must not overwrite the
  // results of a newer one.
  const runId = useRef<symbol | null>(null)

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const list = await call<Space[]>('spaces.list', {})
        if (active) setSpaces([...list].sort(personalFirst))
      } catch {
        // ignore — search stays empty until spaces load
      }
    })()
    return () => {
      active = false
    }
  }, [])

  const runSearch = useCallback(
    async (text: string, id: symbol) => {
      if (runId.current !== id) return
      setSearching(true)
      try {
        const batches = await Promise.all(
          spaces.map(async (space): Promise<ResultRow[]> => {
            const { spaceId, name: spaceName } = space
            try {
              // The backend caches the index before its first build finishes.
              // A replacement query in this space must wait for that build.
              const pending = pendingQueries.get(spaceId)
              if (pending) await pending.catch(() => {})
              if (runId.current !== id) return []
              const request = call<{ noteIds: string[] }>('search.query', { spaceId, query: text }).finally(() => {
                pendingQueries.delete(spaceId)
              })
              pendingQueries.set(spaceId, request)
              const { noteIds } = await request
              if (runId.current !== id || noteIds.length === 0) return []

              const notes = await call<NoteSummary[]>('notes.list', { spaceId })
              if (runId.current !== id) return []
              const byId = new Map(notes.map((note) => [note.noteId, note]))
              return noteIds.flatMap((noteId) => {
                const note = byId.get(noteId)
                if (!note || note.deleted) return []
                return [{ noteId, name: note.name, updatedAt: note.updatedAt, spaceId, spaceName }]
              })
            } catch {
              // An unsearchable space shouldn't break the rest.
              return []
            }
          })
        )
        if (runId.current !== id) return
        const rows = batches.flat()
        rows.sort((a, b) => b.updatedAt - a.updatedAt)
        setResults(rows)
      } finally {
        if (runId.current === id) setSearching(false)
      }
    },
    [spaces]
  )

  // Every query change goes through here so the restored query on a remount
  // is the last one the user typed.
  const onQueryChange = useCallback((text: string) => {
    runId.current = null
    setLastSearchQuery(text)
    setInput({ text })
  }, [])

  // Re-run whenever Search is (or becomes) the top screen — results go
  // stale while the editor sits on top of the stack.
  const isCurrent = nav.current.name === 'search'
  useEffect(() => {
    if (!isCurrent) return
    const text = input.text.trim()
    if (text === '') {
      setResults([])
      setSearching(false)
      return
    }
    const id = Symbol()
    runId.current = id
    const timer = setTimeout(() => {
      void runSearch(text, id)
    }, DEBOUNCE_MS)
    return () => {
      runId.current = null
      clearTimeout(timer)
    }
  }, [isCurrent, input, runSearch])

  const renderItem = useCallback(
    ({ item }: { item: ResultRow }) => (
      <TouchableOpacity
        style={[styles.row, { borderBottomColor: theme.colors.border }]}
        onPress={() => {
          nav.push('editor', { spaceId: item.spaceId, noteId: item.noteId })
        }}
        activeOpacity={0.7}
      >
        <Text style={[styles.name, { color: theme.colors.text }]} numberOfLines={1}>
          {item.name || 'Untitled'}
        </Text>
        <Text style={[styles.meta, { color: theme.colors.textMuted }]} numberOfLines={1}>
          {formatRelativeTime(item.updatedAt)} · {item.spaceName}
        </Text>
      </TouchableOpacity>
    ),
    [nav, styles, theme]
  )

  const keyExtractor = useCallback((item: ResultRow) => `${item.spaceId}/${item.noteId}`, [])

  const trimmed = query.trim()

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.bg }]}>
      <View style={styles.header}>
        <TextInput
          style={[
            styles.input,
            {
              backgroundColor: theme.colors.inputBg,
              borderColor: theme.colors.border,
              color: theme.colors.text
            }
          ]}
          value={query}
          onChangeText={onQueryChange}
          placeholder="Search notes"
          placeholderTextColor={theme.colors.textMuted}
          returnKeyType="search"
          autoCorrect={false}
          autoFocus={autoFocus}
        />
        {query !== '' ? (
          <TouchableOpacity
            style={styles.clear}
            onPress={() => {
              onQueryChange('')
            }}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <Text style={[styles.clearText, { color: theme.colors.textMuted }]}>×</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {searching ? <ActivityIndicator style={styles.spinner} color={theme.colors.primary} /> : null}

      <FlatList
        data={results}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={[styles.emptyText, { color: theme.colors.textMuted }]}>
              {trimmed === ''
                ? 'Search across every space — note titles and contents.'
                : `No notes contain "${trimmed}".`}
            </Text>
          </View>
        }
      />
    </SafeAreaView>
  )
}

function useStyles() {
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          flex: 1
        },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: 16,
          paddingTop: spacing.md,
          paddingBottom: 8,
          gap: 4
        },
        input: {
          flex: 1,
          height: 40,
          paddingHorizontal: 12,
          borderRadius: corner.card,
          borderWidth: 1,
          fontSize: textSize.body
        },
        clear: {
          padding: spacing.sm
        },
        clearText: {
          fontSize: textSize.title,
          fontWeight: textWeight.semibold
        },
        spinner: {
          marginTop: 8
        },
        listContent: {
          flexGrow: 1
        },
        row: {
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderBottomWidth: StyleSheet.hairlineWidth,
          gap: spacing.xs
        },
        name: {
          fontSize: textSize.body,
          fontWeight: textWeight.regular
        },
        meta: {
          fontSize: textSize.small
        },
        empty: {
          flex: 1,
          justifyContent: 'center',
          alignItems: 'center',
          padding: 24
        },
        emptyText: {
          fontSize: textSize.body,
          textAlign: 'center'
        }
      }),
    []
  )
}
