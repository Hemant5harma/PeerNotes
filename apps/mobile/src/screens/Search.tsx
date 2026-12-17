import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View
} from 'react-native'
import { ArrowUpLeft, Check, ChevronDown, History, Layers2, Search as SearchIcon, X } from 'lucide-react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { call } from '../api'
import { folderTrail, indexFolderTree } from '../folderTree'
import { useBackHandler, useNav } from '../nav'
import { getLastSearchQuery, resetScrollApplied, setLastSearchQuery } from '../screenMemory'
import { getSelectedSpace } from '../selectedSpace'
import { useTheme } from '../theme'
import { radii, space, type, weight } from '../theme/tokens'
import type { Folder, NoteSummary, Space } from '../types'

type Snippet = { text: string; ranges: [number, number][]; matchLine: number }
type Hit = Pick<NoteSummary, 'noteId' | 'name' | 'excerpt' | 'updatedAt' | 'pinned' | 'folderId'> & {
  snippet?: Snippet
}
type Result = Hit & { spaceId: string; path: string }

type Destination = Pick<Result, 'spaceId' | 'folderId' | 'path'>
type Filters = { allSpaces: boolean; folder: Destination | null; pinned: boolean; recent: boolean }

const DEBOUNCE_MS = 150
const RECENT_MS = 7 * 24 * 60 * 60 * 1000
const pendingQueries = new Map<string, Promise<{ hits: Hit[] }>>()
let recents: string[] = []
let rememberedFilters: Filters = { allSpaces: true, folder: null, pinned: false, recent: false }
type RetainedSearch = {
  text: string
  spaces: Space[]
  filters: Filters
  results: Result[]
  failures: string[]
  searching: boolean
  offset: number
}
const retainedSearches = new WeakMap<object, RetainedSearch>()

function rememberQuery(query: string) {
  if (query) recents = [query, ...recents.filter((entry) => entry !== query)].slice(0, 8)
}

function emphasise(value: string, query: string, accent: string, selected: string) {
  const needle = query.toLowerCase()
  const lower = value.toLowerCase()
  const ranges: [number, number][] = []
  for (
    let match = needle ? lower.indexOf(needle) : -1;
    match !== -1;
    match = lower.indexOf(needle, match + needle.length)
  ) {
    ranges.push([match, match + needle.length])
  }
  return markMatches(value, ranges, accent, selected)
}

function markMatches(value: string, ranges: [number, number][], accent: string, selected: string) {
  const parts: React.ReactNode[] = []
  let from = 0
  for (const [match, end] of ranges) {
    parts.push(value.slice(from, match))
    from = end
    parts.push(
      <Text key={match} style={{ color: accent, backgroundColor: selected, fontWeight: weight.semibold }}>
        {value.slice(match, from)}
      </Text>
    )
  }
  parts.push(value.slice(from))
  return parts
}

function ResultContent({ item, query, open }: { item: Result; query: string; open: (item: Result) => void }) {
  const { colors } = useTheme()
  const name = item.name || 'Untitled'
  const preview = item.snippet?.text ?? item.excerpt
  return (
    <TouchableOpacity
      style={[styles.row, { borderColor: colors.border }]}
      accessibilityRole="button"
      accessibilityLabel={[name, preview, item.path].filter(Boolean).join(', ')}
      onPress={() => open(item)}
    >
      <Text style={[styles.rowTitle, { color: colors.text }]} numberOfLines={1}>
        {emphasise(name, query, colors.accent, colors.selected)}
      </Text>
      {preview ? (
        <Text style={[styles.secondary, { color: colors.textMuted }]} numberOfLines={2}>
          {item.snippet
            ? markMatches(preview, item.snippet.ranges, colors.accent, colors.selected)
            : emphasise(preview, query, colors.accent, colors.selected)}
        </Text>
      ) : null}
      <Text style={[styles.meta, { color: colors.textMuted }]} numberOfLines={1}>
        {item.path}
      </Text>
    </TouchableOpacity>
  )
}

const SearchResult = React.memo?.(ResultContent) ?? ResultContent

function renderChip({
  label,
  id = label,
  active,
  onPress,
  colors
}: {
  label: string
  id?: string
  active: boolean
  onPress: () => void
  colors: ReturnType<typeof useTheme>['colors']
}) {
  return (
    <TouchableOpacity
      key={id}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      style={styles.chipTarget}
      onPress={onPress}
    >
      <View
        style={[
          styles.chipFace,
          {
            backgroundColor: active ? colors.selected : colors.paper,
            borderColor: active ? colors.accent : colors.borderStrong
          }
        ]}
      >
        {active ? <Check size={16} color={colors.accent} /> : null}
        <Text style={[styles.secondary, { color: active ? colors.accent : colors.text }]}>{label}</Text>
      </View>
    </TouchableOpacity>
  )
}

export default function Search() {
  const nav = useNav()
  const route = nav.current
  const routeQuery = typeof route.params?.query === 'string' ? route.params.query : undefined
  const routeSpaceId = route.params?.spaceId
  const { colors } = useTheme()
  const [retained] = useState(() => retainedSearches.get(route))
  const [spaces, setSpaces] = useState<Space[]>(() => retained?.spaces ?? [])
  const [spaceLoad, setSpaceLoad] = useState<'loading' | 'ready' | 'failed'>(retained ? 'ready' : 'loading')
  const [spaceAttempt, setSpaceAttempt] = useState(0)
  const [input, setInput] = useState(() => ({ text: retained?.text ?? routeQuery ?? getLastSearchQuery() }))
  const [savedFilters, setFilters] = useState<Filters>(
    () =>
      retained?.filters ??
      (routeQuery !== undefined || routeSpaceId !== undefined
        ? { allSpaces: routeSpaceId === undefined, folder: null, pinned: false, recent: false }
        : rememberedFilters)
  )
  const [menu, setMenu] = useState<'scope' | 'folder' | null>(null)
  const [destinations, setDestinations] = useState<Destination[]>([])
  const [loadingFolders, setLoadingFolders] = useState(false)
  const [results, setResults] = useState<Result[]>(() => retained?.results ?? [])
  const [searching, setSearching] = useState(retained?.searching ?? false)
  const [failures, setFailures] = useState<string[]>(() => retained?.failures ?? [])
  const runId = useRef<symbol | null>(null)
  const list = useRef<FlatList<Result>>(null)
  const offset = useRef(retained?.offset ?? 0)
  const restoreOffset = useRef(offset.current)
  const skipRestoredSearch = useRef(Boolean(retained && !retained.searching))
  const query = input.text.trim()
  const selectedSpaceId = getSelectedSpace()
  const currentSpace =
    routeSpaceId === undefined
      ? (spaces.find((item) => item.spaceId === selectedSpaceId) ?? spaces[0])
      : spaces.find((item) => item.spaceId === routeSpaceId)
  const filters = useMemo(
    () =>
      !savedFilters.allSpaces &&
      savedFilters.folder &&
      currentSpace &&
      savedFilters.folder.spaceId !== currentSpace.spaceId
        ? { ...savedFilters, folder: null }
        : savedFilters,
    [currentSpace, savedFilters]
  )
  const scopePath = filters.folder?.path ?? (!filters.allSpaces ? currentSpace?.name : undefined)

  useBackHandler(() => {
    if (menu === null) return false
    setMenu(null)
    return true
  })

  useEffect(() => {
    if (retained && spaceAttempt === 0) return
    let active = true
    void call<Space[]>('spaces.list', {})
      .then((items) => {
        if (!active) return
        setSpaces(
          [...items].sort(
            (a, b) => Number(b.kind === 'personal') - Number(a.kind === 'personal') || a.name.localeCompare(b.name)
          )
        )
        setSpaceLoad('ready')
      })
      .catch(() => {
        if (active) setSpaceLoad('failed')
      })
    return () => {
      active = false
    }
  }, [retained, spaceAttempt])

  const scopedSpaces = useMemo(
    () => (filters.allSpaces ? spaces : spaces.filter((item) => item.spaceId === currentSpace?.spaceId)),
    [currentSpace, filters.allSpaces, spaces]
  )

  useEffect(() => {
    for (const { spaceId } of scopedSpaces) {
      void call('search.build', { spaceId, warm: true }).catch(() => {})
    }
  }, [scopedSpaces])

  useEffect(() => {
    if (menu !== 'folder') return
    let active = true
    setLoadingFolders(true)
    void Promise.all(
      scopedSpaces.map(async ({ spaceId, name }) => {
        try {
          const folders = (await call<Folder[]>('folders.list', { spaceId })).filter((folder) => !folder.deleted)
          const { byId } = indexFolderTree(folders)
          return folders.map(({ folderId }) => ({
            spaceId,
            folderId,
            path: [name, ...folderTrail(byId, folderId).map((folder) => folder.name)].join(' › ')
          }))
        } catch {
          return []
        }
      })
    ).then((batches) => {
      if (active) {
        setDestinations(batches.flat().sort((a, b) => a.path.localeCompare(b.path)))
        setLoadingFolders(false)
      }
    })
    return () => {
      active = false
    }
  }, [menu, scopedSpaces])

  const runSearch = useCallback(
    async (text: string, id: symbol) => {
      if (runId.current !== id) return
      setSearching(true)
      try {
        await Promise.all(
          scopedSpaces.map(async ({ spaceId, name: spaceName }) => {
            const pending = pendingQueries.get(spaceId)
            if (pending) await pending.catch(() => {})
            if (runId.current !== id) return
            const request = call<{ hits: Hit[] }>('search.query', { spaceId, query: text, details: true }).finally(
              () => {
                pendingQueries.delete(spaceId)
              }
            )
            pendingQueries.set(spaceId, request)
            let batch: Result[] = []
            let failed = false
            try {
              const { hits } = await request
              if (runId.current !== id) return
              const folders = hits.some((note) => note.folderId)
                ? await call<Folder[]>('folders.list', { spaceId }).catch(() => [])
                : []
              const { byId } = indexFolderTree(folders)
              batch = hits
                .map((hit) => ({
                  ...hit,
                  spaceId,
                  path: [spaceName, ...folderTrail(byId, hit.folderId ?? null).map((folder) => folder.name)].join(' › ')
                }))
                .sort((a, b) => b.updatedAt - a.updatedAt)
            } catch {
              failed = true
            }
            if (runId.current !== id) return
            setResults((previous) => {
              const start = previous.findIndex((hit) => hit.spaceId === spaceId)
              if (start === -1) return [...previous, ...batch]
              return [
                ...previous.slice(0, start),
                ...batch,
                ...previous.slice(start).filter((hit) => hit.spaceId !== spaceId)
              ]
            })
            setFailures((previous) => [
              ...previous.filter((failedSpaceId) => failedSpaceId !== spaceId),
              ...(failed ? [spaceId] : [])
            ])
          })
        )
      } finally {
        if (runId.current === id) setSearching(false)
      }
    },
    [scopedSpaces]
  )

  useEffect(() => {
    if (!query || spaceLoad !== 'ready') return
    if (skipRestoredSearch.current) {
      skipRestoredSearch.current = false
      return
    }
    const id = Symbol()
    runId.current = id
    setSearching(true)
    const timer = setTimeout(() => void runSearch(input.text.trim(), id), DEBOUNCE_MS)
    return () => {
      runId.current = null
      clearTimeout(timer)
    }
  }, [input, query, runSearch, spaceLoad])

  const resetOffset = useCallback(() => {
    offset.current = 0
    restoreOffset.current = 0
    list.current?.scrollToOffset({ offset: 0, animated: false })
  }, [])

  useEffect(() => {
    if (filters === savedFilters) return
    if (routeQuery === undefined && routeSpaceId === undefined) rememberedFilters = filters
    setFilters(filters)
    resetOffset()
  }, [filters, savedFilters, resetOffset, routeQuery, routeSpaceId])

  const changeQuery = useCallback(
    (value: string) => {
      runId.current = null
      resetOffset()
      setLastSearchQuery(value)
      setResults([])
      setFailures([])
      setSearching(Boolean(value.trim()))
      setInput({ text: value })
    },
    [resetOffset]
  )

  function changeFilters(next: Filters) {
    resetOffset()
    if (next.allSpaces !== filters.allSpaces) {
      runId.current = null
      setResults([])
      setFailures([])
      setSearching(Boolean(query))
    }
    if (routeQuery === undefined && routeSpaceId === undefined) rememberedFilters = next
    setFilters(next)
  }

  const open = useCallback(
    ({ spaceId, noteId, snippet }: Result) => {
      rememberQuery(query)
      retainedSearches.set(route, {
        text: input.text,
        spaces,
        filters,
        results,
        failures,
        searching,
        offset: offset.current
      })
      const scrollTo = snippet?.matchLine
      if (scrollTo !== undefined) {
        resetScrollApplied(spaceId, noteId, scrollTo)
        void nav.push('editor', { spaceId, noteId, scrollTo }, route)
      } else {
        void nav.push('editor', { spaceId, noteId }, route)
      }
    },
    [failures, filters, input.text, nav, query, results, route, searching, spaces]
  )

  const visibleResults = useMemo(() => {
    const cutoff = Date.now() - RECENT_MS
    return results.filter(
      (item) =>
        (!filters.folder || (filters.folder.folderId === item.folderId && filters.folder.spaceId === item.spaceId)) &&
        (!filters.pinned || item.pinned) &&
        (!filters.recent || item.updatedAt >= cutoff)
    )
  }, [filters, results])
  const renderItem = useCallback(
    ({ item }: { item: Result }) => <SearchResult item={item} query={query} open={open} />,
    [open, query]
  )

  function chooseScope(allSpaces: boolean) {
    changeFilters({
      ...filters,
      allSpaces,
      folder: allSpaces || filters.folder?.spaceId === currentSpace?.spaceId ? filters.folder : null
    })
    setMenu(null)
  }

  const pending = spaceLoad === 'loading' || (spaceLoad === 'ready' && searching)
  const failedSpaces = scopedSpaces.filter(({ spaceId }) => failures.includes(spaceId)).map(({ name }) => name)
  const searchFailure =
    spaceLoad === 'failed'
      ? 'Couldn’t search your spaces'
      : failedSpaces.length
        ? 'Couldn’t search ' + failedSpaces.join(', ')
        : ''

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: colors.paper }]}>
      <View style={[styles.header, { borderColor: colors.border }]}>
        <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>
          Search
        </Text>
        <View style={[styles.field, { borderColor: colors.borderStrong }]}>
          <SearchIcon size={20} color={colors.textMuted} strokeWidth={1.75} />
          <TextInput
            style={[styles.input, { color: colors.text }]}
            accessibilityLabel="Search notes"
            value={input.text}
            onChangeText={changeQuery}
            onSubmitEditing={() => rememberQuery(query)}
            placeholder="Search notes"
            placeholderTextColor={colors.textMuted}
            returnKeyType="search"
            autoCorrect={false}
            autoFocus={retained === undefined && routeQuery === undefined}
          />
          {input.text ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              style={styles.iconButton}
              onPress={() => {
                rememberQuery(query)
                changeQuery('')
              }}
            >
              <X size={20} color={colors.textMuted} strokeWidth={1.75} />
            </TouchableOpacity>
          ) : null}
        </View>
        <View style={styles.scope}>
          <TouchableOpacity
            style={[styles.scopeButton, { backgroundColor: colors.paper2, borderColor: colors.border }]}
            accessibilityRole="button"
            accessibilityLabel={'Search scope, ' + (filters.allSpaces ? 'All spaces' : 'This space')}
            accessibilityState={{ expanded: menu === 'scope', disabled: routeSpaceId !== undefined }}
            disabled={routeSpaceId !== undefined}
            onPress={() => setMenu(menu === 'scope' ? null : 'scope')}
          >
            <Layers2 size={20} color={colors.text} strokeWidth={1.75} />
            <Text style={[styles.controlText, { color: colors.text }]}>
              {filters.allSpaces ? 'All spaces' : 'This space'}
            </Text>
            {routeSpaceId === undefined ? <ChevronDown size={16} color={colors.text} strokeWidth={1.75} /> : null}
          </TouchableOpacity>
          {scopePath ? (
            <Text style={[styles.scopeName, { color: colors.textMuted }]} numberOfLines={1}>
              {scopePath}
            </Text>
          ) : null}
        </View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.chips}
        >
          {renderChip({
            colors,
            label: 'Folder',
            active: filters.folder !== null,
            onPress: () => setMenu(menu === 'folder' ? null : 'folder')
          })}
          {renderChip({
            colors,
            label: 'Pinned',
            active: filters.pinned,
            onPress: () => changeFilters({ ...filters, pinned: !filters.pinned })
          })}
          {renderChip({
            colors,
            label: 'Edited recently',
            active: filters.recent,
            onPress: () => changeFilters({ ...filters, recent: !filters.recent })
          })}
        </ScrollView>
      </View>

      {menu !== null ? (
        <ScrollView style={[styles.menu, { backgroundColor: colors.paper2 }]} keyboardShouldPersistTaps="handled">
          {menu === 'scope' ? (
            <>
              {renderChip({
                colors,
                label: 'This space',
                active: !filters.allSpaces,
                onPress: () => chooseScope(false)
              })}
              {renderChip({ colors, label: 'All spaces', active: filters.allSpaces, onPress: () => chooseScope(true) })}
            </>
          ) : loadingFolders ? (
            <ActivityIndicator accessibilityLabel="Loading folders" color={colors.accent} />
          ) : (
            <>
              {renderChip({
                colors,
                label: 'Any folder',
                active: filters.folder === null,
                onPress: () => {
                  changeFilters({ ...filters, folder: null })
                  setMenu(null)
                }
              })}
              {destinations.map((folder) =>
                renderChip({
                  colors,
                  label: folder.path,
                  id: folder.spaceId + '/' + folder.folderId,
                  active: filters.folder?.spaceId === folder.spaceId && filters.folder.folderId === folder.folderId,
                  onPress: () => {
                    changeFilters({ ...filters, folder })
                    setMenu(null)
                  }
                })
              )}
            </>
          )}
        </ScrollView>
      ) : null}

      {query ? (
        <FlatList
          ref={list}
          data={visibleResults}
          renderItem={renderItem}
          keyExtractor={(item) => item.spaceId + '/' + item.noteId}
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={16}
          onScroll={(event) => {
            if (!restoreOffset.current) offset.current = event.nativeEvent.contentOffset.y
          }}
          onContentSizeChange={() => {
            if (!visibleResults.length || !restoreOffset.current || !list.current) return
            list.current.scrollToOffset({ offset: restoreOffset.current, animated: false })
            restoreOffset.current = 0
          }}
          ListHeaderComponent={
            !pending || visibleResults.length > 0 ? (
              <>
                {!pending && searchFailure ? (
                  <View style={styles.failure}>
                    <Text accessibilityLiveRegion="polite" style={[styles.secondary, { color: colors.text }]}>
                      {searchFailure}
                    </Text>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel="Retry search"
                      style={styles.retry}
                      onPress={() => {
                        if (spaceLoad === 'failed') {
                          setSpaceLoad('loading')
                          setSpaceAttempt((attempt) => attempt + 1)
                        } else {
                          setSearching(true)
                          setInput({ text: input.text })
                        }
                      }}
                    >
                      <Text style={[styles.controlText, { color: colors.accent }]}>Retry</Text>
                    </TouchableOpacity>
                  </View>
                ) : null}
                {!searchFailure || visibleResults.length > 0 ? (
                  <Text accessibilityRole="header" style={[styles.section, { color: colors.text }]}>
                    {visibleResults.length === 1 ? '1 result' : visibleResults.length + ' results'}
                  </Text>
                ) : null}
              </>
            ) : undefined
          }
          ListEmptyComponent={
            !pending && !searchFailure ? (
              <Text style={[styles.empty, { color: colors.textMuted }]}>No notes match this search.</Text>
            ) : undefined
          }
          ListFooterComponent={
            pending ? (
              <ActivityIndicator accessibilityLabel="Searching notes" style={styles.spinner} color={colors.accent} />
            ) : undefined
          }
        />
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled">
          <Text accessibilityRole="header" style={[styles.section, { color: colors.text }]}>
            Recent searches
          </Text>
          {recents.length ? (
            recents.map((entry) => (
              <TouchableOpacity
                key={entry}
                accessibilityRole="button"
                accessibilityLabel={'Search for ' + entry}
                style={[styles.recent, { borderColor: colors.border }]}
                onPress={() => changeQuery(entry)}
              >
                <History size={20} color={colors.textMuted} strokeWidth={1.75} />
                <Text style={[styles.recentText, { color: colors.text }]}>{entry}</Text>
                <ArrowUpLeft size={16} color={colors.textMuted} strokeWidth={1.75} />
              </TouchableOpacity>
            ))
          ) : (
            <Text style={[styles.empty, { color: colors.textMuted }]}>Search note titles and contents.</Text>
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: { paddingHorizontal: space.lg, paddingTop: space.lg, borderBottomWidth: 1 },
  heading: { fontSize: type.display, fontWeight: weight.semibold, marginBottom: space.md },
  field: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.md,
    borderWidth: 1,
    borderRadius: radii.control
  },
  input: { flex: 1, minHeight: 48, paddingVertical: space.sm, paddingRight: space.sm, fontSize: type.body },
  iconButton: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  scope: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginTop: space.sm },
  scopeButton: {
    minHeight: 48,
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    borderWidth: 1,
    borderRadius: radii.control
  },
  scopeName: { flex: 1, fontSize: type.ui },
  controlText: { flexShrink: 1, fontSize: type.ui, fontWeight: weight.semibold },
  chips: { gap: space.xs, paddingVertical: space.xs },
  chipTarget: { minHeight: 48, minWidth: 48, justifyContent: 'center' },
  chipFace: {
    minHeight: 32,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: space.xs,
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingHorizontal: space.md,
    paddingVertical: space.xs
  },
  menu: { flexGrow: 0, maxHeight: 192, paddingHorizontal: space.lg },
  section: {
    paddingHorizontal: space.lg,
    paddingTop: space.lg,
    paddingBottom: space.sm,
    fontSize: type.body,
    fontWeight: weight.semibold
  },
  row: {
    minHeight: 96,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    gap: space.xs,
    borderBottomWidth: 1,
    justifyContent: 'center'
  },
  rowTitle: { fontSize: type.body, fontWeight: weight.semibold },
  secondary: { fontSize: type.ui },
  meta: { fontSize: type.small },
  spinner: { marginVertical: space.sm },
  failure: { paddingHorizontal: space.lg, paddingTop: space.sm },
  retry: { alignSelf: 'flex-start', minWidth: 48, minHeight: 48, justifyContent: 'center' },
  empty: { padding: space.lg, fontSize: type.ui },
  recent: {
    minHeight: 48,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    alignItems: 'center',
    flexDirection: 'row',
    gap: space.md,
    borderBottomWidth: 1
  },
  recentText: { flex: 1, fontSize: type.body }
})
