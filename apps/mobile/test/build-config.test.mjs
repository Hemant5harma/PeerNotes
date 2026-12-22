// No personal identifiers or personal accounts in tracked files: the mobile app builds
// with local tooling only (no Expo account, no EAS).
//
// - "No hosted build-service configuration": app.json has no `owner` and no
//   `extra.eas`, and no eas.json exists.
// - "Fork builds mobile without any account" (release signing falls back
//   cleanly): the release-signing transform wires the gitignored
//   android/keystore.properties into the release build and falls back to
//   debug signing when it is absent.

import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { applyReleaseSigning } = require('../plugins/release-signing-transform.js')

const appJson = require('../app.json')
const easJsonPath = fileURLToPath(new URL('../eas.json', import.meta.url))
const pluginPath = fileURLToPath(new URL('../plugins/with-release-signing.js', import.meta.url))

test('the local AI key module declares the version required by Expo Gradle', () => {
  const gradle = readFileSync(new URL('../modules/ai-key/android/build.gradle', import.meta.url), 'utf8')
  assert.match(gradle, /^version\s*=\s*['"]\d+\.\d+\.\d+['"]/m)
})

// The standard Expo SDK android/app/build.gradle shape (trimmed to the parts
// the transform touches): debug signingConfig, debug and release buildTypes,
// both pointing at signingConfigs.debug.
const SAMPLE_BUILD_GRADLE = `apply plugin: "com.android.application"
apply plugin: "org.jetbrains.kotlin.android"
apply plugin: "com.facebook.react"

def projectRoot = rootDir.getAbsoluteFile().getParentFile().getAbsolutePath()

react {
    entryFile = file(["node", "-e", "require('expo/scripts/resolveAppEntry')", projectRoot, "android", "absolute"].execute(null, rootDir).text.trim())
    autolinkLibrariesWithApp()
}

android {
    ndkVersion rootProject.ext.ndkVersion
    compileSdk rootProject.ext.compileSdkVersion

    namespace "app.peernotes.mobile"
    defaultConfig {
        applicationId "app.peernotes.mobile"
        minSdkVersion rootProject.ext.minSdkVersion
        targetSdkVersion rootProject.ext.targetSdkVersion
        versionCode 1
        versionName "1.0"
    }
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution! In production, you need to generate your own keystore file.
            // see https://reactnative.dev/docs/signed-apk-android.
            signingConfig signingConfigs.debug
            minifyEnabled enableMinifyInReleaseBuilds
            proguardFiles getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro"
        }
    }
}

dependencies {
    implementation("com.facebook.react:react-android")
}
`

test('no hosted build-service configuration', () => {
  assert.equal(appJson.expo.owner, undefined, 'app.json must not set an Expo owner')
  assert.equal(appJson.expo.extra?.eas, undefined, 'app.json must not set extra.eas')
  assert.equal(existsSync(easJsonPath), false, 'apps/mobile/eas.json must not exist')
})

test('the Android APK and Bare backend target arm64 only', () => {
  const plugin = appJson.expo.plugins.find((entry) => Array.isArray(entry) && entry[0] === 'expo-build-properties')
  assert.deepEqual(plugin?.[1].android.buildArchs, ['arm64-v8a'])
  // Compresses native libraries in the APK; Android unpacks them once, at install.
  assert.equal(plugin[1].android.useLegacyPackaging, true)

  const bundle = require('../package.json').scripts['bundle:backend']
  assert.doesNotMatch(bundle, /(?:^|\s)--preset(?:[\s=]|$)/)
  const hosts = [...bundle.matchAll(/(?:^|\s)--host(?:\s+|=)(\S+)/g)].map(([, host]) => host)
  assert.deepEqual(hosts, ['android-arm64'])
})

test('AI writing leaves Android cleartext blocked and excludes credentials from backups', () => {
  const buildProperties = appJson.expo.plugins.find(
    (entry) => Array.isArray(entry) && entry[0] === 'expo-build-properties'
  )
  assert.notEqual(buildProperties[1].android.usesCleartextTraffic, true)
  assert.equal(appJson.expo.android.allowBackup, false)

  const config = require('../modules/ai-key/expo-module.config.json')
  assert.deepEqual(config.android.modules, ['app.peernotes.aikey.AiKeyModule'])
  const source = (path) => readFileSync(new URL('../modules/ai-key/android/src/main/' + path, import.meta.url), 'utf8')
  const manifest = source('AndroidManifest.xml')
  assert.match(manifest, /android:fullBackupContent="@xml\/peernotes_ai_backup"/)
  assert.match(manifest, /android:dataExtractionRules="@xml\/peernotes_ai_extraction"/)
  assert.match(
    source('res/xml/peernotes_ai_backup.xml'),
    /<exclude domain="sharedpref" path="peernotes_ai_key.xml" \/>/
  )
  const extraction = source('res/xml/peernotes_ai_extraction.xml')
  for (const mode of ['cloud-backup', 'device-transfer']) {
    assert.ok(
      extraction
        .split('<' + mode + '>')[1]
        .split('</' + mode + '>')[0]
        .includes('peernotes_ai_key.xml')
    )
  }
})

test('release-signing plugin is registered in app.json', () => {
  assert.ok(Array.isArray(appJson.expo.plugins), 'expo.plugins must be an array')
  assert.ok(
    appJson.expo.plugins.includes('./plugins/with-release-signing'),
    'plugins must include ./plugins/with-release-signing'
  )
  assert.equal(existsSync(pluginPath), true, 'plugins/with-release-signing.js must exist')
})

test('release signing falls back cleanly when no keystore is configured', () => {
  const out = applyReleaseSigning(SAMPLE_BUILD_GRADLE)

  // keystore.properties is loaded from the android root dir, only if present
  assert.match(out, /def keystorePropertiesFile = rootProject\.file\("keystore\.properties"\)/)
  assert.match(
    out,
    /if \(keystorePropertiesFile\.exists\(\)\) \{\s*keystoreProperties\.load\(new FileInputStream\(keystorePropertiesFile\)\)/
  )

  // a release signingConfig is added, populated only when the file exists
  assert.match(out, /signingConfigs \{\s*release \{\s*if \(keystorePropertiesFile\.exists\(\)\) \{/)
  assert.match(out, /storeFile file\(keystoreProperties\['storeFile'\]\)/)
  assert.match(out, /storePassword keystoreProperties\['storePassword'\]/)
  assert.match(out, /keyAlias keystoreProperties\['keyAlias'\]/)
  assert.match(out, /keyPassword keystoreProperties\['keyPassword'\]/)

  // release builds use the keystore when configured, debug signing otherwise
  assert.match(
    out,
    /signingConfig keystorePropertiesFile\.exists\(\) \? signingConfigs\.release : signingConfigs\.debug/
  )
  // the debug buildType keeps plain debug signing
  assert.match(out, /debug \{\s*signingConfig signingConfigs\.debug\s*\}/)
  // the loader lands after the apply-plugin block and before the android block
  const lastApply = out.lastIndexOf('apply plugin:')
  const loaderAt = out.indexOf('def keystorePropertiesFile')
  const androidAt = out.indexOf('android {')
  assert.ok(lastApply < loaderAt && loaderAt < androidAt, 'loader must sit between the plugin block and android {}')
})

test('applyReleaseSigning is idempotent', () => {
  const once = applyReleaseSigning(SAMPLE_BUILD_GRADLE)
  assert.equal(applyReleaseSigning(once), once, 'applying the transform twice must equal applying it once')
})

test('a template without a signingConfigs block gains a release signingConfig', () => {
  const without = SAMPLE_BUILD_GRADLE.replace(/^[ \t]*signingConfigs \{[\s\S]*?\n[ \t]*\}\n[ \t]*\}\n/m, '')
  assert.doesNotMatch(without, /^[ \t]*signingConfigs \{/m, 'fixture must lack a signingConfigs block')

  const out = applyReleaseSigning(without)
  assert.match(out, /signingConfigs \{\s*release \{\s*if \(keystorePropertiesFile\.exists\(\)\) \{/)
  assert.match(
    out,
    /signingConfig keystorePropertiesFile\.exists\(\) \? signingConfigs\.release : signingConfigs\.debug/
  )
  assert.equal(applyReleaseSigning(out), out, 'transform must stay idempotent on the fallback path')
})
