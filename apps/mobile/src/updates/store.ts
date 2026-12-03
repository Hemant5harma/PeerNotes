import { compareVersions } from './version'

const RELEASES = 'https://github.com/Hemant5harma/PeerNotes/releases/'
export const CHECK_PERIOD = 6 * 60 * 60 * 1000
export type Release = { version: string; notesUrl: string }
export type UpdateState =
  | { state: 'idle' | 'checking' | 'up-to-date' }
  | { state: 'downloading'; percent: number }
  | ({ state: 'ready' } & Release)
  | { state: 'failed'; reason: 'network' | 'download' | 'unverified' }
export type Snapshot = {
  status: UpdateState
  available: Release | null
  lastCheck: number | null
  dismissed: boolean
  enabled: boolean
}
type Feed = { version: string; channel: string; artifacts: { platform: string; url: string }[] }
export type UpdateDependencies = {
  enabled: boolean
  version: string
  initialize: () => Promise<void>
  get: <T>(key: string, fallback: T) => T
  set: (key: string, value: unknown) => Promise<void>
  fetchText: (url: string) => Promise<string>
  canDownload: () => Promise<boolean>
  download: (url: string, filename: string, progress: (percent: number) => void) => Promise<string>
  remove: (uri: string) => Promise<void>
  verify: (params: { path: string; manifest: string; sig: string; platform: 'android-apk' }) => Promise<unknown>
  install: (uri: string) => Promise<void>
  now: () => number
}

export function nativeFilePath(uri: string): string {
  if (!uri.startsWith('file:///')) throw new Error('Expected a native file URI')
  return decodeURIComponent(uri.slice('file://'.length))
}

export function createUpdateStore(deps: UpdateDependencies) {
  let snapshot: Snapshot = {
    status: { state: 'idle' },
    available: null,
    lastCheck: null,
    dismissed: false,
    enabled: deps.enabled
  }
  let candidate: { release: Release; manifest: string; sig: string; url: string } | null = null
  let verifiedUri: string | null = null
  let busy = false
  let installing = false
  const listeners = new Set<() => void>()
  const publish = (patch: Partial<Snapshot>) => {
    snapshot = { ...snapshot, ...patch }
    for (const listener of listeners) listener()
  }
  const fail = (reason: Extract<UpdateState, { state: 'failed' }>['reason']) =>
    publish({ status: { state: 'failed', reason } })

  async function download() {
    if (!deps.enabled || !candidate || busy || verifiedUri) return
    busy = true
    let uri: string | null = null
    let verifying = false
    try {
      if (!(await deps.canDownload())) return
      const next = candidate
      publish({ status: { state: 'downloading', percent: 0 } })
      uri = await deps.download(next.url, `PeerNotes-${next.release.version}.apk`, (percent) => {
        if (Number.isFinite(percent))
          publish({ status: { state: 'downloading', percent: Math.max(0, Math.min(100, percent)) } })
      })
      verifying = true
      await deps.verify({ path: nativeFilePath(uri), manifest: next.manifest, sig: next.sig, platform: 'android-apk' })
      verifiedUri = uri
      publish({ status: { state: 'ready', ...next.release } })
    } catch {
      verifiedUri = null
      if (uri) {
        try {
          await deps.remove(uri)
        } catch {
          /* Installation remains disabled even if cache cleanup fails. */
        }
      }
      fail(verifying ? 'unverified' : 'download')
    } finally {
      busy = false
    }
  }

  async function check(automatic = false) {
    if (!deps.enabled || busy || installing) return
    await deps.initialize()
    if (busy || installing || (automatic && deps.get<boolean>('updates.autoCheck', true) === false)) return
    // Keep an already verified update ready; changing channel never downgrades it.
    if (verifiedUri) return
    busy = true
    candidate = null
    publish({ status: { state: 'checking' }, available: null })
    try {
      const lastCheck = deps.now()
      publish({ lastCheck })
      await deps.set('updates.lastCheck', lastCheck)
      const channel = deps.get<string>('updates.channel', 'stable') === 'beta' ? 'beta' : 'stable'
      const url = RELEASES + 'download/feed/' + channel + '.json'
      const [manifest, signature] = await Promise.all([deps.fetchText(url), deps.fetchText(url + '.sig')])
      const feed = JSON.parse(manifest) as Feed
      if (feed.channel !== channel || !Array.isArray(feed.artifacts) || !/^[0-9a-f]{128}$/i.test(signature.trim()))
        throw new Error('Invalid feed')
      if (compareVersions(deps.version, feed.version) >= 0) {
        publish({ status: { state: 'up-to-date' } })
        return
      }
      const artifacts = feed.artifacts.filter((artifact) => artifact?.platform === 'android-apk')
      if (artifacts.length !== 1) throw new Error('Missing APK')
      // Feed metadata is untrusted until the backend verifies the downloaded file.
      // Restrict downloads to our release origin; never open feed-supplied links.
      const artifactUrl = artifacts[0].url
      if (
        typeof artifactUrl !== 'string' ||
        !artifactUrl.startsWith(RELEASES + 'download/v' + feed.version + '/') ||
        /[\s?#]/.test(artifactUrl)
      )
        throw new Error('Invalid APK URL')
      const release = { version: feed.version, notesUrl: RELEASES + 'tag/v' + feed.version }
      candidate = { release, manifest, sig: signature.trim(), url: artifactUrl }
      publish({ status: { state: 'idle' }, available: release })
    } catch {
      fail('network')
    } finally {
      busy = false
    }
    if (candidate) await download()
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    check,
    download,
    dismiss: () => publish({ dismissed: true }),
    async load() {
      if (!deps.enabled) return
      await deps.initialize()
      publish({ lastCheck: deps.get<number | null>('updates.lastCheck', null) })
    },
    async install() {
      if (!deps.enabled || !verifiedUri || snapshot.status.state !== 'ready' || installing) return
      installing = true
      const uri = verifiedUri
      try {
        await deps.install(uri)
      } catch {
        /* Keep the verified APK ready for permission or installer retries. */
      } finally {
        installing = false
        if (candidate) publish({ status: { state: 'ready', ...candidate.release } })
      }
    }
  }
}
