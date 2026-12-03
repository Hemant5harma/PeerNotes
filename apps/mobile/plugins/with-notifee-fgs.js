// Expo config plugin: declare Notifee's foreground service with the
// `dataSync` type in the generated AndroidManifest.
//
// Why this exists: Android 14 (API 34) crashes with
// MissingForegroundServiceTypeException when a foreground service starts
// without a manifest-declared `android:foregroundServiceType`.
// @notifee/react-native 9.1.8 ships no Expo config plugin, and its bundled
// core aar declares the service with `foregroundServiceType="shortService"`
// (a ~3-minute OS limit, wrong for a long-running sync service), so the app
// manifest must override it with `tools:replace`.
//
// The manifest merge then produces:
//   <service android:name="app.notifee.core.ForegroundService"
//       android:foregroundServiceType="dataSync"
//       tools:replace="android:foregroundServiceType" />
//
// The matching FOREGROUND_SERVICE, FOREGROUND_SERVICE_DATA_SYNC and
// POST_NOTIFICATIONS permissions live in app.json; the runtime notification
// permission is requested in src/foreground.ts before the service starts.

const { withAndroidManifest } = require('@expo/config-plugins')

const NOTIFEE_FGS_NAME = 'app.notifee.core.ForegroundService'

module.exports = function withNotifeeFgs(config) {
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest
    const app = manifest?.application?.[0]
    if (!app) return config

    if (!app.service) app.service = []

    const declared = app.service.some((service) => service?.$?.['android:name'] === NOTIFEE_FGS_NAME)
    if (!declared) {
      app.service.push({
        $: {
          'android:name': NOTIFEE_FGS_NAME,
          'android:foregroundServiceType': 'dataSync',
          'tools:replace': 'android:foregroundServiceType'
        }
      })
    }

    // `tools:replace` is only valid XML when the tools namespace is declared
    // on the root <manifest> element; add it if the template lacks it.
    if (manifest.$ && !manifest.$['xmlns:tools']) {
      manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools'
    }

    return config
  })
}
