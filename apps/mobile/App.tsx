import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import type { AppStateStatus } from 'react-native'
import { SafeAreaProvider, useSafeAreaInsets, SafeAreaView } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import NetInfo from '@react-native-community/netinfo'
import type { NetInfoState } from '@react-native-community/netinfo'
import { CalendarClock, FolderOpen, Search } from 'lucide-react-native'

import { backend, call, onEvent } from './src/api'
import { flushAll } from './src/lifecycle'
import { isBackgroundSyncEnabled, onBackgroundSyncEnabledChanged } from './src/foreground'
import { NavProvider, useNav } from './src/nav'
import { useDeepLinks } from './src/deeplinks'
import { SettingsProvider } from './src/settings'
import { ThemeProvider, useTheme, type Theme } from './src/theme'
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
  { route: 'home', icon: FolderOpen, label: 'Spaces' },
  { route: 'search', icon: Search, label: 'Search' },
  { route: 'today', icon: CalendarClock, label: 'Today' }
]

function isTopLevel(name: string): boolean {
  return TABS.some((tab) => tab.route === name)
}

function TabBar({
  active,
  onSelect,
  bottomInset
}: {
  active: string
  onSelect: (route: string) => void
  bottomInset: number
}) {
  const theme = useTheme()

  return (
    <View
      style={[
        styles.tabBar,
        {
          backgroundColor: theme.colors.bgElevated,
          borderTopColor: theme.colors.border,
          paddingBottom: bottomInset,
          height: 56 + bottomInset
        }
      ]}
    >
      {TABS.map((tab) => {
        const isActive = tab.route === active
        const color = isActive ? theme.colors.primary : theme.colors.textMuted
        const Icon = tab.icon
        return (
          <TouchableOpacity
            key={tab.route}
            style={styles.tabItem}
            activeOpacity={0.7}
            onPress={() => {
              if (tab.route !== active) onSelect(tab.route)
            }}
            onLongPress={() => {
              if (tab.route === 'home') {
                // Long-pressing Spaces opens the space switcher on Home.
                // The Home screen listens for a nav param via a side-channel
                // event; here we just re-select the Spaces tab to surface it.
                onSelect('home')
              }
            }}
          >
            <Icon size={20} color={color} strokeWidth={1.75} />
            <Text style={[styles.tabLabel, { color }]}>{tab.label}</Text>
          </TouchableOpacity>
        )
      })}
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
  const { current, reset } = useNav()
  useDeepLinks()
  useEraseRestart()
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const showTabBar = isTopLevel(current.name)

  let screen: React.ReactNode = null
  switch (current.name) {
    case 'starting':
      screen = <Starting {...current.params} />
      break
    case 'home':
      screen = <Home {...current.params} />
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
        <TabBar
          active={current.name}
          onSelect={(route) => {
            reset(route)
          }}
          bottomInset={insets.bottom}
        />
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
    height: 56,
    borderTopWidth: StyleSheet.hairlineWidth
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2
  },
  tabLabel: {
    fontSize: textSize.small,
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
