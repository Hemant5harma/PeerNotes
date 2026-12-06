import React, { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { ArrowRight, Bookmark, X } from 'lucide-react-native'

import { call, onEvent } from '../api'
import { clearKeptPlace, getKeptPlace, loadKeptPlace, subscribeKeptPlace, type KeptPlace } from '../keptPlace'
import { useTheme } from '../theme'
import { radii, space, type, weight } from '../theme/tokens'
import type { NoteSummary } from '../types'

export function useResumePlace() {
  const [place, setPlace] = useState<KeptPlace | null>(null)

  useEffect(() => {
    let active = true
    let request = 0
    const check = async (candidate: KeptPlace | null) => {
      const id = ++request
      if (candidate === null) {
        setPlace(null)
        return
      }
      const { spaceId, noteId } = candidate
      const notes = await call<NoteSummary[]>('notes.list', { spaceId }).catch(() => null)
      if (!notes) return
      if (!active || id !== request || getKeptPlace() !== candidate) return
      if (notes.some((note) => note.noteId === noteId && !note.deleted)) setPlace(candidate)
      else clearKeptPlace(spaceId, noteId)
    }
    const unsubscribe = subscribeKeptPlace((candidate) => {
      setPlace(null)
      void check(candidate)
    })
    void loadKeptPlace().then(() => {
      if (active && request === 0) void check(getKeptPlace())
    })
    const off = onEvent((name, data) => {
      const candidate = getKeptPlace()
      if (
        candidate &&
        (name === 'spaces.changed' ||
          (name === 'space.changed' && (data as { spaceId?: string } | null)?.spaceId === candidate.spaceId))
      ) {
        void check(candidate)
      }
    })
    return () => {
      active = false
      unsubscribe()
      off()
    }
  }, [])

  return place
}

export function ResumeCard({ place, onResume }: { place: KeptPlace; onResume: () => void }) {
  const { colors } = useTheme()
  const title = place.title || 'Untitled'
  return (
    <View style={[styles.card, { backgroundColor: colors.paper2, borderColor: colors.border }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Resume ${title}`} onPress={onResume}>
        <View style={styles.top}>
          <Bookmark size={20} strokeWidth={1.75} color={colors.accent} />
          <Text style={[styles.label, { color: colors.textMuted }]}>Keep my place</Text>
          <Text style={[styles.action, { color: colors.accent }]}>Resume</Text>
          <ArrowRight size={20} strokeWidth={1.75} color={colors.accent} />
        </View>
        <View style={styles.copy}>
          <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
            {title}
          </Text>
          <Text style={[styles.excerpt, { color: colors.textMuted }]} numberOfLines={2}>
            {place.excerpt}
          </Text>
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Forget kept place"
        onPress={() => clearKeptPlace(place.spaceId, place.noteId)}
        style={styles.dismiss}
      >
        <X size={20} strokeWidth={1.75} color={colors.textMuted} />
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  card: { marginHorizontal: space.lg, marginBottom: space.sm, borderWidth: 1, borderRadius: radii.card },
  top: {
    minHeight: space.xxxl,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.lg,
    paddingRight: space.xxxl
  },
  label: { flex: 1, fontSize: type.small, fontWeight: weight.semibold, lineHeight: 16 },
  action: { fontSize: type.ui, fontWeight: weight.semibold, lineHeight: 20 },
  copy: { paddingHorizontal: space.lg, paddingBottom: space.lg, gap: space.tight },
  title: { fontFamily: 'serif', fontSize: type.title, fontWeight: weight.semibold, lineHeight: 28 },
  excerpt: { fontSize: type.ui, lineHeight: 20 },
  dismiss: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: space.xxxl,
    height: space.xxxl,
    alignItems: 'center',
    justifyContent: 'center'
  }
})
