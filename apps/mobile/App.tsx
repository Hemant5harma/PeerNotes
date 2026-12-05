import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, AppState, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import type { AppStateStatus } from 'react-native'
import { SafeAreaProvider, useSafeAreaInsets, SafeAreaView } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import NetInfo from '@react-native-community/netinfo'
import type { NetInfoState } from '@react-native-community/netinfo'
import { CalendarDays, PanelsTopLeft, Search, SquarePen } from 'lucide-react-native'

import { backend, call, onEvent } from './src/api'
import { flushAll } from './src/lifecycle'
import { isBackgroundSyncEnabled, onBackgroundSyncEnabledChanged } from './src/foreground'
import { NavProvider, useNav, type Route } from './src/nav'
import { useDeepLinks } from './src/deeplinks'
import { SettingsProvider } from './src/settings'
import { ThemeProvider, useTheme } from './src/theme'
import Starting from './src/screens/Starting'
import Home from './src/screens/Home'
import Spaces from './src/screens/Spaces'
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
import NoteInfo from './src/screens/NoteInfo'
import Invite from './src/screens/Invite'
import LinkApprovalPrompt from './src/screens/LinkApprovalPrompt'
import FabMenu from './src/screens/FabMenu'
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
        const [spaces, selected] = await Promise.all([call<Space[]>('spaces.list', {}), loadSelectedSpace()])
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
  return resolved?.route === route ? resolved.space : null
}

function TabBar({
  homeSpace,
  onLibraryChange,
  bottomInset
}: {
  homeSpace: Space | null
  onLibraryChange: (open: boolean) => void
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
    if (creatingRef.current || !space?.writable) return
    creatingRef.current = true
    setCreating(true)
    setMenuRoute(null)
    try {
      const folderId = name === 'folderNotes' ? (current.params?.folderId ?? null) : null
      const target = await createNewNote(space.spaceId, folderId, kind)
      await push('editor', target)
    } catch (error) {
      Alert.alert('Couldn’t create note', userMessage(error))
    } finally {
      creatingRef.current = false
      setCreating(false)
    }
  }

  const disabled = creating || !space?.writable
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
            accessibilityHint={isActive && tab.route === 'home' ? 'Opens Library' : undefined}
            onPress={() => {
              if (tab.route !== active) {
                onLibraryChange(false)
                void reset(tab.route)
              } else if (tab.route === 'home') {
                if (name === 'home') onLibraryChange(true)
                else void reset('home').then(() => onLibraryChange(true))
              }
            }}
            onLongPress={
              tab.route === 'home'
                ? () => {
                    onLibraryChange(false)
                    void reset('home')
                  }
                : undefined
            }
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
      <TouchableOpacity
        style={[styles.newNote, { backgroundColor: disabled ? theme.colors.paper2 : theme.colors.accent }]}
        disabled={disabled}
        activeOpacity={0.75}
        accessibilityRole="button"
        accessibilityLabel="New note"
        accessibilityHint="Long-press for more options"
        accessibilityState={{ disabled, busy: creating }}
        onPress={() => void create('note')}
        onLongPress={() => {
          if (!disabled) setMenuRoute(current)
        }}
      >
        <SquarePen size={20} color={disabled ? theme.colors.textMuted : theme.colors.onAccent} strokeWidth={1.75} />
        <Text style={[styles.newNoteLabel, { color: disabled ? theme.colors.textMuted : theme.colors.onAccent }]}>
          New note
        </Text>
      </TouchableOpacity>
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
  useEffect(
    () =>
      onEvent((name) => {
        if (name !== 'account.erased') return
        void (async () => {
          try {
            await backend.restart()
          } catch {
            /* Starting shows the backend error and a retry */
          }
          await reset('starting')
        })()
      }),
    [reset]
  )
}

function Root() {
  const { current } = useNav()
  useDeepLinks()
  useEraseRestart()
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const showTabBar = showsTabBar(current.name)
  const [homeSpace, setHomeSpace] = useState<Space | null>(null)
  const [libraryOpen, setLibraryOpen] = useState(false)

  let screen: React.ReactNode = null
  switch (current.name) {
    case 'starting':
      screen = <Starting {...current.params} />
      break
    case 'home':
      screen = <Home drawerOpen={libraryOpen} onDrawerOpenChange={setLibraryOpen} onCurrentSpaceChange={setHomeSpace} />
      break
    case 'spaces':
      screen = <Spaces {...current.params} />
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
      screen = <FolderNotes {...current.params} />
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
      screen = <JoinSpace />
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
    case 'invite':
      screen = <Invite />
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
    case 'noteInfo':
      screen = <NoteInfo {...current.params} />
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
      {showTabBar ? (
        <TabBar homeSpace={homeSpace} onLibraryChange={setLibraryOpen} bottomInset={insets.bottom} />
      ) : null}
    </View>
  )
}

function useBackendLifecycle() {
  const chain = useRef<Promise<void>>(Promise.resolve())
  const suspended = useRef(false)
  const backgroundSync = useRef(isBackgroundSyncEnabled())

  useEffect(() => {
    const enqueue = (task: () => Promise<void>) => {
      chain.current = chain.current.then(task).catch(() => {})
      return chain.current
    }
    const flushAndSuspend = async () => {
      if (backend.worklet === null || suspended.current) return
      await flushAll()
      if (backgroundSync.current) return
      suspended.current = true
      await backend.call('app.suspend', {}, { timeoutMs: 3000 }).catch(() => {})
      backend.worklet?.suspend()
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
        enqueue(async () => {
          if (!suspended.current) return
          suspended.current = false
          if (backend.worklet === null) return
          backend.worklet.resume()
          await backend.call('app.resume', {}).catch(() => {})
        })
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
    const report = (state: NetInfoState) => {
      const online = state.isConnected === true
      const expensive = state.details?.isConnectionExpensive === true
      call('app.networkChanged', { online, expensive }).catch(() => {})
    }
    const unsubscribe = NetInfo.addEventListener(report)
    NetInfo.fetch()
      .then(report)
      .catch(() => {})
    return unsubscribe
  }, [])
}

function UnhealthyOverlay() {
  const { current, reset } = useNav()
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const [unhealthy, setUnhealthy] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [failed, setFailed] = useState(false)
  const onStarting = current.name === 'starting'

  useEffect(() => backend.on('backend-unhealthy', () => setUnhealthy(true)), [])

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
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.lg,
    gap: spacing.sm,
    borderRadius: corner.card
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
    paddingVertical: 12,
    paddingHorizontal: spacing.xxl,
    borderRadius: corner.card
  },
  overlayButtonText: {
    fontSize: textSize.body,
    fontWeight: textWeight.semibold
  }
})
