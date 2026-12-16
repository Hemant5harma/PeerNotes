// Expo config plugin: Android "Share -> PeerNotes" target and launcher shortcuts.
//
// Share target: adds an ACTION_SEND text/plain intent-filter on the main
// activity. MainActivity is patched so an incoming SEND intent is rewritten
// into a VIEW intent for `peernotes://share?text=<encoded>` (on launch and in
// onNewIntent). The JS side then only needs expo-linking (getInitialURL and the
// 'url' event) - no third-party share library.
//
// Shortcuts: static launcher shortcuts "New note" (peernotes://new) and
// "Today" (peernotes://today) via res/xml/shortcuts.xml. Both use the same
// confirmation as other deep links because an intent extra can be supplied by any app.

const fs = require('fs')
const path = require('path')
const { withAndroidManifest, withStringsXml, withMainActivity, withDangerousMod } = require('@expo/config-plugins')

const MARKER = 'PeerNotesShareRewrite'

function mainActivityOf(manifest) {
  const app = manifest?.application?.[0]
  const activities = app?.activity || []
  return activities.find((a) => a?.$?.['android:name'] === '.MainActivity') || activities[0] || null
}

function withShareIntentFilter(config) {
  return withAndroidManifest(config, (cfg) => {
    const activity = mainActivityOf(cfg.modResults.manifest)
    if (!activity) return cfg
    if (!activity['intent-filter']) activity['intent-filter'] = []
    const has = activity['intent-filter'].some((f) =>
      (f.action || []).some((a) => a?.$?.['android:name'] === 'android.intent.action.SEND')
    )
    if (!has) {
      activity['intent-filter'].push({
        action: [{ $: { 'android:name': 'android.intent.action.SEND' } }],
        category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
        data: [{ $: { 'android:mimeType': 'text/plain' } }]
      })
    }
    return cfg
  })
}

function withShortcutsManifest(config) {
  return withAndroidManifest(config, (cfg) => {
    const activity = mainActivityOf(cfg.modResults.manifest)
    if (!activity) return cfg
    if (!activity['meta-data']) activity['meta-data'] = []
    const has = activity['meta-data'].some((m) => m?.$?.['android:name'] === 'android.app.shortcuts')
    if (!has) {
      activity['meta-data'].push({
        $: { 'android:name': 'android.app.shortcuts', 'android:resource': '@xml/shortcuts' }
      })
    }
    return cfg
  })
}

function withShortcutStrings(config) {
  return withStringsXml(config, (cfg) => {
    const strings = cfg.modResults.resources.string || (cfg.modResults.resources.string = [])
    const add = (name, value) => {
      if (!strings.some((s) => s?.$?.name === name)) strings.push({ $: { name }, _: value })
    }
    add('shortcut_new_note_short', 'New note')
    add('shortcut_new_note_long', 'Create a new note')
    add('shortcut_today_short', 'Today')
    add('shortcut_today_long', "Open today's note")
    return cfg
  })
}

function withShortcutsXml(config) {
  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const pkg = cfg.android?.package
      const dir = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'xml')
      fs.mkdirSync(dir, { recursive: true })
      const shortcut = (id, uri, short, long) => `  <shortcut
    android:shortcutId="${id}"
    android:enabled="true"
    android:shortcutShortLabel="@string/${short}"
    android:shortcutLongLabel="@string/${long}">
    <intent
      android:action="android.intent.action.VIEW"
      android:data="${uri}"
      android:targetPackage="${pkg}"
      android:targetClass="${pkg}.MainActivity" />
  </shortcut>
`
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">
${shortcut('new_note', 'peernotes://new', 'shortcut_new_note_short', 'shortcut_new_note_long')}${shortcut('today', 'peernotes://today', 'shortcut_today_short', 'shortcut_today_long')}</shortcuts>
`
      fs.writeFileSync(path.join(dir, 'shortcuts.xml'), xml)
      return cfg
    }
  ])
}

const HELPER = `
  // ${MARKER}: turn Share -> PeerNotes (ACTION_SEND text/*) into a
  // peernotes://share?text=... VIEW intent so expo-linking delivers it to JS
  // (&truncated=1 when cut).
  private fun ${MARKER}(intent: android.content.Intent?): android.content.Intent? {
    if (intent == null || intent.action != android.content.Intent.ACTION_SEND) return intent
    val type = intent.type ?: return intent
    if (!type.startsWith("text/")) return intent
    val text = intent.getCharSequenceExtra(android.content.Intent.EXTRA_TEXT)?.toString() ?: return intent
    val clipped = if (text.length > 20000) text.substring(0, 20000) else text
    val truncated = if (clipped.length < text.length) "&truncated=1" else ""
    intent.action = android.content.Intent.ACTION_VIEW
    intent.data = android.net.Uri.parse("peernotes://share?text=" + android.net.Uri.encode(clipped) + truncated)
    return intent
  }

  override fun onNewIntent(intent: android.content.Intent) {
    super.onNewIntent(${MARKER}(intent) ?: intent)
  }
`

function withShareMainActivity(config) {
  return withMainActivity(config, (cfg) => {
    const mod = cfg.modResults
    if (mod.language !== 'kt') {
      console.warn('[with-share-and-shortcuts] MainActivity is not Kotlin; share target JS bridge not injected.')
      return cfg
    }
    let src = mod.contents
    if (!src.includes('pnFindEscape')) {
      src = src.replace(
        /\}\s*$/,
        `
  override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
    if (event.keyCode == android.view.KeyEvent.KEYCODE_ESCAPE &&
        currentFocus?.getTag(com.facebook.react.R.id.view_tag_native_id) == "pn-note-find") {
      val context = (application as com.facebook.react.ReactApplication).reactHost?.currentReactContext
      if (context != null) {
        if (event.action == android.view.KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
          context.emitDeviceEvent("pnFindEscape")
        }
        return true
      }
    }
    return super.dispatchKeyEvent(event)
  }
}
`
      )
    }
    if (src.includes(MARKER)) {
      mod.contents = src
      return cfg
    }
    // rewrite the launch intent before super.onCreate
    const onCreate = /(override fun onCreate\(savedInstanceState: Bundle\?\)\s*\{)/
    if (onCreate.test(src)) {
      src = src.replace(onCreate, `$1\n    setIntent(${MARKER}(intent) ?: intent)`)
    } else {
      src = src.replace(
        /\}\s*$/,
        `\n  override fun onCreate(savedInstanceState: android.os.Bundle?) {\n    setIntent(${MARKER}(intent) ?: intent)\n    super.onCreate(null)\n  }\n}\n`
      )
    }
    src = src.replace(/\}\s*$/, `${HELPER}}\n`)
    mod.contents = src
    return cfg
  })
}

module.exports = function withShareAndShortcuts(config) {
  config = withShareIntentFilter(config)
  config = withShortcutsManifest(config)
  config = withShortcutStrings(config)
  config = withShortcutsXml(config)
  config = withShareMainActivity(config)
  return config
}
