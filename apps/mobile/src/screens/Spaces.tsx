import React, { useCallback, useEffect, useState } from 'react'
import { FlatList, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { ChevronRight, LockKeyhole, Plus, UsersRound } from 'lucide-react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { call } from '../api'
import { useLiveRefresh } from '../hooks/useLiveRefresh'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import type { Space } from '../types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type SpacesProps = Record<string, unknown>

// v2 home screen: the spaces list (Personal first). The v1 Notebooks flow
// (notebooks → notes) is replaced by spaces → folders → notes → editor.

function spaceMeta(space: Space): string {
  const kind = space.kind === 'personal' ? 'Personal' : 'Shared'
  if (!space.writable) return `${kind} · Read-only`
  if (space.kind === 'shared' && space.role !== null) return `${kind} · ${space.role}`
  return kind
}

const SpaceRow = React.memo(function SpaceRow({ item, open }: { item: Space; open: (item: Space) => void }) {
  const { colors } = useTheme()
  const Icon = item.kind === 'personal' ? LockKeyhole : UsersRound
  return (
    <TouchableOpacity
      style={[styles.row, { borderColor: colors.border }]}
      accessibilityRole="button"
      accessibilityLabel={item.name + ', ' + spaceMeta(item)}
      onPress={() => open(item)}
    >
      <Icon size={20} color={colors.textMuted} strokeWidth={1.75} />
      <View style={styles.rowText}>
        <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
          {item.name}
        </Text>
        <Text style={[styles.meta, { color: colors.textMuted }]} numberOfLines={1}>
          {spaceMeta(item)}
        </Text>
      </View>
      <ChevronRight size={20} color={colors.textMuted} strokeWidth={1.75} />
    </TouchableOpacity>
  )
})

export default function Spaces(_props: SpacesProps) {
  const nav = useNav()
  const theme = useTheme()

  const [list, setList] = useState<Space[]>([])
  const [loading, setLoading] = useState(true)

  const fetchSpaces = useCallback(async () => {
    try {
      const spaces = await call<Space[]>('spaces.list', {})
      const sorted = [...spaces].sort((a, b) => {
        if (a.kind === 'personal' && b.kind !== 'personal') return -1
        if (b.kind === 'personal' && a.kind !== 'personal') return 1
        return a.name.localeCompare(b.name)
      })
      setList(sorted)
    } catch {
      // ignore — keep stale list
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void fetchSpaces()
  }, [fetchSpaces])
  useLiveRefresh(() => {
    void fetchSpaces()
  })

  const open = useCallback(
    (item: Space) => {
      nav.push('folders', { spaceId: item.spaceId, spaceName: item.name })
    },
    [nav]
  )
  const renderItem = useCallback(({ item }: { item: Space }) => <SpaceRow item={item} open={open} />, [open])

  const keyExtractor = useCallback((item: Space) => item.spaceId, [])

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.paper }]}>
      <View style={[styles.header, { borderColor: theme.colors.border }]}>
        <Text
          accessibilityRole="header"
          style={[styles.headerTitle, { color: theme.colors.text }]}
          numberOfLines={1}
          ellipsizeMode="tail"
        >
          Spaces
        </Text>
        <TouchableOpacity
          style={styles.actionButton}
          accessibilityRole="button"
          accessibilityLabel="New space"
          onPress={() => nav.push('createSpace')}
        >
          <Plus size={22} color={theme.colors.accent} strokeWidth={1.75} />
        </TouchableOpacity>
      </View>

      <FlatList
        data={list}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        refreshing={loading}
        onRefresh={fetchSpaces}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={[styles.emptyText, { color: theme.colors.textMuted }]}>No spaces yet.</Text>
            <TouchableOpacity
              style={[styles.emptyButton, { backgroundColor: theme.colors.accent }]}
              accessibilityRole="button"
              accessibilityLabel="New space"
              onPress={() => nav.push('createSpace')}
            >
              <Text style={[styles.emptyButtonText, { color: theme.colors.onAccent }]}>+ New space</Text>
            </TouchableOpacity>
          </View>
        }
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    minHeight: 56,
    paddingLeft: spacing.lg,
    paddingRight: spacing.xs,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1
  },
  headerTitle: { flex: 1, fontSize: textSize.title, fontWeight: textWeight.semibold },
  actionButton: { minHeight: 48, minWidth: 48, alignItems: 'center', justifyContent: 'center' },
  listContent: { flexGrow: 1 },
  row: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1
  },
  rowText: { flex: 1, gap: spacing.tight },
  name: { fontSize: textSize.body },
  meta: { fontSize: textSize.ui },
  empty: {
    minHeight: 144,
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
    gap: spacing.md
  },
  emptyText: { fontSize: textSize.body },
  emptyButton: {
    minHeight: 48,
    minWidth: 48,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: corner.control
  },
  emptyButtonText: { fontSize: textSize.body, fontWeight: textWeight.semibold }
})
