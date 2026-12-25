import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, AppState, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import type { AppStateStatus } from 'react-native'
import { SafeAreaProvider, useSafeAreaInsets, SafeAreaView } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import NetInfo from '@react-native-community/netinfo'
import type { NetInfoState } from '@react-native-community/netinfo'
import { CalendarDays, PanelsTopLeft, Search, SquarePen, ChevronDown, PenTool } from 'lucide-react-native'

import { backend, call, onEvent } from './src/api'
import { useBackendEvent } from './src/hooks/useBackendEvent'
import { spaceAccessMessage } from '@peernotes/shared/space-access'
import { NoteExporter } from './src/components/NoteExporter'
import { flushAll } from './src/lifecycle'
import { initBackgroundSync, isBackgroundSyncEnabled, onBackgroundSyncEnabledChanged } from './src/foreground'
import { NavProvider, useNav, type Route } from './src/nav'
import { useDeepLinks } from './src/deeplinks'
import { SettingsProvider, useSetting } from './src/settings'
import { eraseWritingSettings } from './src/ai/settings'
import { ThemeProvider, useTheme } from './src/theme'
import Starting from './src/screens/Starting'
import Home from './src/screens/Home'
import CreateSpace from './src/screens/CreateSpace'
import Folders from './src/screens/Folders'
import CreateFolder from './src/screens/CreateFolder'
import FolderNotes from './src/screens/FolderNotes'
import Editor from './src/screens/Editor'
import SearchScreen from './src/screens/Search'
import Today from './src/screens/Today'
import Settings from './src/screens/Settings'
import Onboarding from './src/screens/Onboarding'
import RecoveryPhrase from './src/screens/RecoveryPhrase'
import Devices from './src/screens/Devices'
import Logout from './src/screens/Logout'
import LinkDevice from './src/screens/LinkDevice'
import Profile from './src/screens/Profile'
import Join from './src/screens/Join'
import JoinSpace from './src/screens/JoinSpace'
import ScanQr from './src/screens/ScanQr'
import History from './src/screens/History'
import Revision from './src/screens/Revision'
import ImageViewer from './src/screens/ImageViewer'
import Members from './src/screens/Members'
import LinkApprovalPrompt from './src/screens/LinkApprovalPrompt'
import FabMenu from './src/screens/FabMenu'
import { canWrite } from './src/canWrite'
import { clearNoteUndo, subscribeNoteUndo, undoNoteDelete } from './src/confirm'
import { useLiveRefresh } from './src/hooks/useLiveRefresh'
import { clearScreenMemory, forgetDeletedNotes, getListSpaces, refreshListSpaces } from './src/screenMemory'
import { resolveCurrentSpace } from './src/currentSpace'
import { userMessage } from './src/labels'
import { createNewNote, type NewNoteKind } from './src/newNote'
import { loadSelectedSpace } from './src/selectedSpace'
import type { Space } from './src/types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from './src/theme/tokens'
function UnknownRoute({ route }: { route: string }) {
  const theme = useTheme()
  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.placeholder, { backgroundColor: theme.colors.bg }]}>
      <Text style={[styles.placeholderText, { color: theme.colors.textMuted }]}>Unknown route: {route}</Text>
    </SafeAreaView>
  )
}

const TABS = [
  { route: 'home', icon: PanelsTopLeft, label: 'Spaces' },
  { route: 'search', icon: Search, label: 'Search' },
  { route: 'today', icon: CalendarDays, label: 'Today' }
]

const BROWSING_BAR_HEIGHT = 64

function showsTabBar(name: string): boolean {
  return name === 'folderNotes' || TABS.some((tab) => tab.route === name)
}

function useTabSpace(route: Route, homeSpace: Space | null) {
  const [resolved, setResolved] = useState<{ route: Route; space: Space | null } | null>(null)

  useEffect(() => {
    if (route.name === 'home') return
    let latest = 0
    let live = true
    const refresh = async () => {
      const request = ++latest
      try {
        const [spaces, selected] = await Promise.all([
          refreshListSpaces(() => call<Space[]>('spaces.list', {})),
          loadSelectedSpace()
        ])
        const space =
          route.name === 'folderNotes'
            ? (spaces.find((item) => item.spaceId === route.params?.spaceId) ?? null)
            : resolveCurrentSpace(spaces, selected)
        if (live && request === latest) setResolved({ route, space })
      } catch {
        if (live && request === latest) setResolved({ route, space: null })
      }
    }
    void refresh()
    const off = onEvent((name) => {
      if (name === 'spaces.changed' || name === 'space.changed') void refresh()
    })
    return () => {
      live = false
      off()
    }
  }, [route])

  if (route.name === 'home') return homeSpace
  if (resolved?.route === route) return resolved.space
  return route.name === 'folderNotes'
    ? (getListSpaces()?.find((space) => space.spaceId === route.params?.spaceId) ?? null)
    : null
}

function TabBar({
  homeSpace,
  onHomeReselect,
  bottomInset
}: {
  homeSpace: Space | null
  onHomeReselect: () => void
  bottomInset: number
}) {
  const theme = useTheme()
  const { current, push, reset } = useNav()
  const { name } = current
  const active = name === 'folderNotes' ? 'home' : name
  const space = useTabSpace(current, homeSpace)
  const [creating, setCreating] = useState(false)
  const [menuRoute, setMenuRoute] = useState<Route | null>(null)
  const creatingRef = useRef(false)

  const create = async (kind: NewNoteKind) => {
    if (creatingRef.current || !space || !canWrite(space)) return
    creatingRef.current = true
    setCreating(true)
    setMenuRoute(null)
    try {
      const folderId = name === 'folderNotes' ? (current.params?.folderId ?? null) : null
      const target = await createNewNote(space.spaceId, folderId, kind)
      await push('editor', target, current)
    } catch (error) {
      Alert.alert('Couldn’t create note', userMessage(error))
    } finally {
      creatingRef.current = false
      setCreating(false)
    }
  }

  const disabled = creating || !canWrite(space)
  const [defaultKind] = useSetting<'note' | 'ink' | 'ask'>('editor.newNote', 'note')
  const NewIcon = defaultKind === 'ink' ? PenTool : SquarePen
  const newLabel = defaultKind === 'ink' ? 'Handwrite' : 'New note'
  const buttonColor = disabled ? theme.colors.textMuted : theme.colors.onAccent
  return (
    <View
      style={[
        styles.tabBar,
        {
          backgroundColor: theme.colors.paper,
          borderTopColor: theme.colors.border,
          paddingBottom: bottomInset,
          minHeight: BROWSING_BAR_HEIGHT + bottomInset
        }
      ]}
    >
      {TABS.map((tab) => {
        const isActive = tab.route === active
        const color = isActive ? theme.colors.text : theme.colors.textMuted
        const Icon = tab.icon
        return (
          <TouchableOpacity
            key={tab.route}
            style={styles.tabItem}
            activeOpacity={0.7}
            accessibilityRole="tab"
            accessibilityLabel={tab.label}
            accessibilityState={{ selected: isActive }}
            accessibilityHint={name === 'home' && isActive ? 'Scrolls to the top' : undefined}
            onPress={() => {
              if (tab.route !== active) void reset(tab.route)
              else if (name === 'home') onHomeReselect()
              else if (name === 'folderNotes') void reset('home')
            }}
            onLongPress={tab.route === 'home' ? () => void reset('home') : undefined}
          >
            <View style={[styles.tabIcon, isActive && { backgroundColor: theme.colors.selected }]}>
              <Icon size={20} color={color} strokeWidth={1.75} />
            </View>
            <Text style={[styles.tabLabel, { color, fontWeight: isActive ? textWeight.semibold : textWeight.regular }]}>
              {tab.label}
            </Text>
          </TouchableOpacity>
        )
      })}
      <View style={[styles.newNote, { backgroundColor: disabled ? theme.colors.paper2 : theme.colors.accent }]}>
        <TouchableOpacity
          style={styles.newMain}
          disabled={disabled}
          activeOpacity={0.75}
          accessibilityRole="button"
          accessibilityLabel={newLabel}
          accessibilityHint="Long-press for more options"
          accessibilityState={{ disabled, busy: creating }}
          onPress={() => (defaultKind === 'ask' ? setMenuRoute(current) : void create(defaultKind))}
          onLongPress={() => {
            if (!disabled) setMenuRoute(current)
          }}
        >
          <NewIcon size={20} color={buttonColor} strokeWidth={1.75} />
          <Text style={[styles.newNoteLabel, { color: disabled ? theme.colors.textMuted : theme.colors.onAccent }]}>
            {newLabel}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.newChoices, { borderLeftColor: buttonColor }]}
          accessibilityLabel="Choose note type"
          accessibilityRole="button"
          accessibilityState={{ disabled, expanded: menuRoute === current }}
          disabled={disabled}
          onPress={() => setMenuRoute(current)}
        >
          <ChevronDown size={19} color={buttonColor} />
        </TouchableOpacity>
      </View>
      <FabMenu
        visible={menuRoute === current && !disabled}
        onPick={(kind) => void create(kind)}
        onClose={() => setMenuRoute(null)}
        bottomOffset={BROWSING_BAR_HEIGHT + bottomInset}
      />
    </View>
  )
}

// Log out of this device / remote erase: the engine erased its data and closed.
// Boot a fresh engine on the now-empty directory; Starting then shows onboarding.
function useEraseRestart() {
  const { reset } = useNav()
  const [erasing, setErasing] = useState(false)
  useEffect(
    () =>
      onEvent((name) => {
        if (name !== 'account.erased') return
        clearScreenMemory()
        clearNoteUndo()
        setErasing(true)
        void (async () => {
          try {
            const removed = await eraseWritingSettings()
            if (!removed)
              Alert.alert(
                'Could not remove saved AI credentials',
                'Clear the app data in Android settings to remove them.'
              )
            await backend.restart()
          } catch {
            /* Starting shows the backend error and a retry */
          }
          await reset('starting')
          setErasing(false)
        })()
      }),
    [reset]
  )
  return erasing
}

function Root() {
  const { current } = useNav()
  useDeepLinks()
  const erasing = useEraseRestart()
  useBackendEvent('spaces.changed', (data) => {
    if ((data as { access?: string } | undefined)?.access === 'person-removed') {
      Alert.alert(spaceAccessMessage('person-removed'))
    }
  })
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const showTabBar = showsTabBar(current.name)
  const [homeSpace, setHomeSpace] = useState<Space | null>(null)
  const [homeScrollRequest, setHomeScrollRequest] = useState(0)
  const [noteUndo, setNoteUndo] = useState<Parameters<typeof undoNoteDelete>[0] | null>(null)
  useEffect(
    () =>
      subscribeNoteUndo((entry) => {
        if (entry) forgetDeletedNotes(entry.spaceId, new Set(entry.notes.map((note) => note.noteId)))
        setNoteUndo(entry)
      }),
    []
  )
  useLiveRefresh(() => void refreshListSpaces(() => call<Space[]>('spaces.list', {})).catch(() => {}), {
    enabled: !erasing && !['home', 'folderNotes', 'starting'].includes(current.name)
  })

  const undoBar = noteUndo ? (
    <SafeAreaView
      edges={['left', 'right']}
      style={[styles.undoBar, { backgroundColor: theme.colors.paper2, borderTopColor: theme.colors.border }]}
    >
      <Text
        accessibilityLiveRegion="polite"
        style={[styles.undoMessage, { color: theme.colors.text }]}
        numberOfLines={1}
      >
        {noteUndo.notes.length === 1
          ? `“${noteUndo.notes[0].name || 'Untitled'}” deleted`
          : `${noteUndo.notes.length} notes deleted`}
      </Text>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel="Undo"
        style={styles.undoButton}
        onPress={() => void undoNoteDelete(noteUndo)}
      >
        <Text style={[styles.undoLabel, { color: theme.colors.accent }]}>Undo</Text>
      </TouchableOpacity>
    </SafeAreaView>
  ) : null
  if (erasing) return null
  const tabBar = showTabBar ? (
    <TabBar
      homeSpace={homeSpace}
      onHomeReselect={() => setHomeScrollRequest((request) => request + 1)}
      bottomInset={insets.bottom}
    />
  ) : null

  let screen: React.ReactNode = null
  switch (current.name) {
    case 'starting':
      screen = <Starting {...current.params} />
      break
    case 'home':
      screen = (
        <Home
          key={current.key}
          scrollRequest={homeScrollRequest}
          onCurrentSpaceChange={setHomeSpace}
          bottomBar={tabBar}
          undoBar={undoBar}
        />
      )
      break
    case 'createSpace':
      screen = <CreateSpace {...current.params} />
      break
    case 'folders':
      screen = <Folders {...current.params} />
      break
    case 'createFolder':
      screen = <CreateFolder {...current.params} />
      break
    case 'folderNotes':
      screen = <FolderNotes bottomBar={tabBar} undoBar={undoBar} />
      break
    case 'editor':
      screen = <Editor key={`${current.params?.spaceId ?? ''}:${current.params?.noteId ?? ''}`} {...current.params} />
      break
    case 'search':
      screen = <SearchScreen {...current.params} />
      break
    case 'today':
      screen = <Today {...current.params} />
      break
    case 'settings':
      screen = <Settings {...current.params} />
      break
    case 'onboarding':
      screen = <Onboarding {...current.params} />
      break
    case 'join':
      screen = <Join />
      break
    case 'joinSpace':
      screen = <JoinSpace key={current.key} />
      break
    case 'scanQr':
      screen = <ScanQr />
      break
    case 'linkDevice':
      screen = <LinkDevice />
      break
    case 'profile':
      screen = <Profile />
      break
    case 'devices':
      screen = <Devices />
      break
    case 'phrase':
      screen = <RecoveryPhrase />
      break
    case 'logout':
      screen = <Logout />
      break
    case 'members':
      screen = <Members />
      break
    case 'history':
      screen = <History />
      break
    case 'revision':
      screen = <Revision />
      break
    case 'imageViewer':
      screen = <ImageViewer {...current.params} />
      break
    default:
      screen = <UnknownRoute route={current.name} />
  }

  return (
    <View
      style={[
        styles.shell,
        {
          backgroundColor: theme.colors.bg,
          paddingBottom: showTabBar ? 0 : insets.bottom
        }
      ]}
    >
      {screen}
      {current.name === 'home' || current.name === 'folderNotes' ? null : (
        <>
          {undoBar}
          {tabBar}
        </>
      )}
    </View>
  )
}

function useBackendLifecycle() {
  const chain = useRef<Promise<void>>(Promise.resolve())
  const backgroundSync = useRef(isBackgroundSyncEnabled())

  useEffect(() => {
    void initBackgroundSync()

    const enqueue = (task: () => Promise<void>) => {
      chain.current = chain.current.then(task).catch(() => {})
      return chain.current
    }
    const flushAndSuspend = async () => {
      if (backend.worklet === null || backend.suspended) return
      await flushAll()
      if (backgroundSync.current) return
      await backend.suspend()
    }
    const stopWatchingSync = onBackgroundSyncEnabledChanged((on) => {
      const wasOn = backgroundSync.current
      backgroundSync.current = on
      if (wasOn && !on && AppState.currentState !== 'active') {
        return enqueue(async () => {
          if (AppState.currentState !== 'active') await flushAndSuspend()
        })
      }
    })
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next === 'background') {
        enqueue(flushAndSuspend)
      } else if (next === 'active') {
        enqueue(() => backend.resume())
      }
    })
    return () => {
      sub.remove()
      stopWatchingSync()
    }
  }, [])
}

function useNetworkState() {
  useEffect(() => {
    let reported = false
    const report = (state: NetInfoState) => {
      reported = true
      const online = state.isConnected === true
      const expensive = state.details?.isConnectionExpensive === true
      backend.networkChanged({ online, expensive })
    }
    const unsubscribe = NetInfo.addEventListener(report)
    NetInfo.fetch()
      .then((state) => {
        if (!reported) report(state)
      })
      .catch(() => {})
    return () => {
      reported = true
      unsubscribe()
    }
  }, [])
}

function UnhealthyOverlay() {
  const { current, reset } = useNav()
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const [unhealthy, setUnhealthy] = useState(backend.unhealthy)
  const [restarting, setRestarting] = useState(false)
  const [failed, setFailed] = useState(false)
  const onStarting = current.name === 'starting'

  useEffect(() => {
    const offUnhealthy = backend.on('backend-unhealthy', () => setUnhealthy(true))
    const offRecovered = backend.on('backend-recovered', () => {
      setUnhealthy(false)
      setFailed(false)
    })
    setUnhealthy(backend.unhealthy)
    return () => {
      offUnhealthy()
      offRecovered()
    }
  }, [])

  const restart = useCallback(async () => {
    if (restarting) return
    setRestarting(true)
    setFailed(false)
    try {
      await backend.restart()
      setUnhealthy(false)
      reset('home')
    } catch {
      setFailed(true)
    } finally {
      setRestarting(false)
    }
  }, [restarting, reset])

  if (!unhealthy || onStarting) return null

  return (
    <View
      style={[
        styles.overlay,
        { backgroundColor: theme.colors.scrim, paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }
      ]}
    >
      <Text style={[styles.overlayText, { color: theme.colors.paper }]}>
        {failed ? 'Restart failed' : "PeerNotes' sync engine stopped responding. Your saved notes are safe."}
      </Text>
      <TouchableOpacity
        style={[styles.overlayButton, { backgroundColor: theme.colors.primary }]}
        onPress={restart}
        disabled={restarting}
        accessibilityRole="button"
        accessibilityLabel={restarting ? 'Restarting' : 'Restart'}
        accessibilityState={{ disabled: restarting, busy: restarting }}
      >
        <Text style={[styles.overlayButtonText, { color: theme.colors.onPrimary }]}>
          {restarting ? 'Restarting…' : 'Restart'}
        </Text>
      </TouchableOpacity>
    </View>
  )
}

export default function App() {
  useBackendLifecycle()
  useNetworkState()
  return (
    <SafeAreaProvider>
      <SettingsProvider>
        <ThemeProvider>
          <NavProvider initial="starting">
            <StatusBar style="auto" />
            <Root />
            <NoteExporter />
            <UnhealthyOverlay />
            <LinkApprovalPrompt />
          </NavProvider>
        </ThemeProvider>
      </SettingsProvider>
    </SafeAreaProvider>
  )
}

const styles = StyleSheet.create({
  shell: {
    flex: 1
  },
  undoBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderTopWidth: StyleSheet.hairlineWidth
  },
  undoMessage: { flex: 1, fontSize: textSize.ui },
  undoButton: {
    minHeight: spacing.xxxl,
    minWidth: spacing.xxxl,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm
  },
  undoLabel: { fontSize: textSize.ui, fontWeight: textWeight.semibold },
  tabBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.sm,
    borderTopWidth: 1
  },
  tabItem: {
    flex: 1,
    minWidth: 48,
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.tight
  },
  tabIcon: {
    width: 48,
    minHeight: 24,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: corner.pill
  },
  tabLabel: {
    fontSize: textSize.small,
    lineHeight: 16,
    textAlign: 'center'
  },
  newNote: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 1,
    marginLeft: spacing.sm,
    borderRadius: corner.card
  },
  newMain: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    flexShrink: 1,
    paddingHorizontal: spacing.md,
    gap: spacing.xs
  },
  newChoices: {
    minWidth: 48,
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    borderLeftWidth: StyleSheet.hairlineWidth
  },
  newNoteLabel: {
    flexShrink: 1,
    fontSize: textSize.ui,
    lineHeight: 20,
    fontWeight: textWeight.semibold
  },
  placeholder: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center'
  },
  placeholderText: {
    fontSize: textSize.body
  },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24
  },
  overlayText: {
    fontSize: textSize.body,
    lineHeight: 24,
    textAlign: 'center'
  },
  overlayButton: {
    marginTop: 24,
    minWidth: spacing.xxxl,
    minHeight: spacing.xxxl,
    justifyContent: 'center',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xxl,
    borderRadius: corner.card
  },
  overlayButtonText: {
    fontSize: textSize.body,
    fontWeight: textWeight.semibold
  }
})
