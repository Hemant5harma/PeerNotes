// Bare worklet: runs the PeerNotes sync engine inside the Bare runtime
// (react-native-bare-kit). Speaks NDJSON-framed JSON-RPC over BareKit IPC with
// the React Native side (see src/backend.ts).

const { IPC } = BareKit
const path = require('bare-path')
const { SpacesCore, createDispatcher, ndjson, constants } = require('@peernotes/core')

const { APP_VERSION } = constants
const { version: appVersion } = require('../package.json')

const WELCOME_NOTE_TEXT = [
  '# Welcome to PeerNotes',
  '',
  '- Tap **New note** to start writing. Long-press it and choose **Quick checklist** to make a list.',
  '- Your notes save on this phone as you write.',
  '- Use **Search** to find words and #tags.',
  '- To link another device, open **Settings**, then **Account & devices**, then **Add a device**.',
  '',
  'Notes sync directly between your devices. Keep PeerNotes open on both at the same time to sync.'
].join('\n')

let core = null
const dispatcher = createDispatcher(() => (core && core.opened ? core : null), { mobile: true })
const reply = (id, res) => IPC.write(ndjson.encode({ t: 'res', id, ...res }))

IPC.on(
  'data',
  ndjson.createDecoder(async (msg) => {
    if (!msg || msg.t !== 'req' || !Number.isInteger(msg.id)) return

    if (msg.method === 'app.init') {
      try {
        if (!core) {
          if (typeof msg.params?.storageDir !== 'string') throw new Error('storageDir required')
          // The engine keeps its data in its own subfolder of the app's storage.
          core = new SpacesCore({
            storageDir: path.join(msg.params.storageDir, 'spaces'),
            platform: 'android',
            appVersion
          })
          // Events are forwarded only here — registered exactly once.
          core.on('event', (name, data) => IPC.write(ndjson.encode({ t: 'evt', name, data })))
          await core.open()
          await core.ensurePersonalSpace({ seed: WELCOME_NOTE_TEXT })
        }
        reply(msg.id, { ok: true, result: { version: APP_VERSION, schemaVersion: 2 } })
      } catch {
        // Tear down the partially-opened core in the background (same cleanup as
        // the desktop's runOpen) without delaying the reply.
        const failed = core
        core = null
        if (failed !== null) {
          try {
            failed.close().catch(() => {})
          } catch {
            // The failed worklet may still hold resources.
          }
        }
        reply(msg.id, { ok: false, error: { code: 'INTERNAL', message: 'Backend failed to start' } })
      }
      return
    }

    reply(msg.id, await dispatcher.handle(msg.method, msg.params))
  })
)

// Safety net in addition to the app.suspend / app.resume RPC calls: when the
// host suspends the worklet (app backgrounded), pause networking and storage.
// SpacesCore.suspend/resume are idempotent and safe before open / after close,
// so the RPC and the Bare-level hook can both fire.
Bare.on('suspend', () => {
  if (core) core.suspend().catch(() => {})
})
Bare.on('resume', () => {
  if (core) core.resume().catch(() => {})
})
