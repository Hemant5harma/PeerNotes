import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { FlatList, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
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

export default function Spaces(_props: SpacesProps) {
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles(theme)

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

  const renderItem = useCallback(
    ({ item }: { item: Space }) => (
      <TouchableOpacity
        style={[styles.row, { borderBottomColor: theme.colors.border }]}
        onPress={() => nav.push('folders', { spaceId: item.spaceId, spaceName: item.name })}
        activeOpacity={0.7}
      >
        <Text style={[styles.rowIcon, { color: theme.colors.primary }]}>{item.kind === 'personal' ? '👤' : '👥'}</Text>
        <View style={styles.rowText}>
          <Text style={[styles.name, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
            {item.name}
          </Text>
          <Text style={[styles.meta, { color: theme.colors.textMuted }]} numberOfLines={1}>
            {spaceMeta(item)}
          </Text>
        </View>
      </TouchableOpacity>
    ),
    [nav, styles, theme]
  )

  const keyExtractor = useCallback((item: Space) => item.spaceId, [])

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.bg }]}>
      <View style={styles.header}>
        <Text style={[styles.headerTitle, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
          Spaces
        </Text>
        <TouchableOpacity
          style={[styles.actionButton, { borderColor: theme.colors.border }]}
          onPress={() => nav.push('createSpace')}
        >
          <Text style={[styles.actionText, { color: theme.colors.primary }]}>+</Text>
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
              style={[styles.emptyButton, { backgroundColor: theme.colors.primary }]}
              onPress={() => nav.push('createSpace')}
            >
              <Text style={styles.emptyButtonText}>+ New space</Text>
            </TouchableOpacity>
          </View>
        }
      />
    </SafeAreaView>
  )
}

function useStyles(theme: { colors: { text: string } }) {
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          flex: 1
        },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: 16,
          paddingVertical: 12
        },
        headerTitle: {
          flex: 1,
          minWidth: 0,
          fontSize: textSize.title,
          fontWeight: textWeight.semibold
        },
        actionButton: {
          paddingVertical: spacing.sm,
          paddingHorizontal: 12,
          borderRadius: corner.card,
          borderWidth: 1
        },
        actionText: {
          fontSize: textSize.ui,
          fontWeight: textWeight.semibold
        },
        listContent: {
          flexGrow: 1
        },
        row: {
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: 16,
          paddingVertical: spacing.lg,
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        rowIcon: {
          fontSize: textSize.title,
          marginRight: 12
        },
        rowText: {
          flex: 1,
          minWidth: 0,
          gap: 2
        },
        name: {
          fontSize: textSize.body,
          fontWeight: textWeight.regular
        },
        meta: {
          fontSize: textSize.ui
        },
        empty: {
          flex: 1,
          justifyContent: 'center',
          alignItems: 'center',
          padding: 24,
          gap: 16
        },
        emptyText: {
          fontSize: textSize.body
        },
        emptyButton: {
          paddingVertical: spacing.md,
          paddingHorizontal: spacing.lg,
          borderRadius: corner.card
        },
        emptyButtonText: {
          color: 'white',
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
        }
      }),
    [theme.colors.text]
  )
}
