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
// POST_NOTIFICATIONS permissions live in app.json.

const { withAndroidManifest, withAppBuildGradle } = require('@expo/config-plugins')

const NOTIFEE_FGS_NAME = 'app.notifee.core.ForegroundService'

// The rest alarm is inexact. If it runs late, Android 15 still needs the
// service to stop from onTimeout, which Notifee 9.1.8 does not implement.
const timeoutGuard = `
abstract class PeerNotesNotifeeTimeout implements com.android.build.api.instrumentation.AsmClassVisitorFactory<com.android.build.api.instrumentation.InstrumentationParameters.None> {
    boolean isInstrumentable(com.android.build.api.instrumentation.ClassData data) {
        return data.className == '${NOTIFEE_FGS_NAME}'
    }

    org.objectweb.asm.ClassVisitor createClassVisitor(
        com.android.build.api.instrumentation.ClassContext context, org.objectweb.asm.ClassVisitor next
    ) {
        return new org.objectweb.asm.ClassVisitor(org.objectweb.asm.Opcodes.ASM9, next) {
            @Override
            void visitEnd() {
                def op = org.objectweb.asm.Opcodes
                def method = super.visitMethod(op.ACC_PUBLIC, 'onTimeout', '(II)V', null, null)
                method.visitCode()
                // Notifee's onStartCommand(null, 0, startId) stops and clears its service state.
                method.visitVarInsn(op.ALOAD, 0)
                method.visitInsn(op.ACONST_NULL)
                method.visitInsn(op.ICONST_0)
                method.visitVarInsn(op.ILOAD, 1)
                method.visitMethodInsn(op.INVOKEVIRTUAL, 'app/notifee/core/ForegroundService', 'onStartCommand', '(Landroid/content/Intent;II)I', false)
                method.visitInsn(op.POP)
                method.visitInsn(op.RETURN)
                method.visitMaxs(4, 3)
                method.visitEnd()
                super.visitEnd()
            }
        }
    }
}

androidComponents.onVariants(androidComponents.selector().all()) { variant ->
    variant.instrumentation.transformClassesWith(
        PeerNotesNotifeeTimeout, com.android.build.api.instrumentation.InstrumentationScope.ALL
    ) {}
}
`

module.exports = function withNotifeeFgs(config) {
  config = withAndroidManifest(config, (config) => {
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
  return withAppBuildGradle(config, (config) => {
    if (!config.modResults.contents.includes('abstract class PeerNotesNotifeeTimeout')) {
      config.modResults.contents += timeoutGuard
    }
    return config
  })
}
