// Expo config plugin: local release signing for PeerNotes Android builds.
//
// The project builds Android locally (`npx expo prebuild --platform android
// --clean` + `cd android && ./gradlew assembleRelease`) with no Expo account
// and no hosted build service. Release signing lives in the generated android
// project: when the gitignored `android/keystore.properties` exists, the
// release buildType signs with its keystore; when it does not, the build
// falls back to debug signing so clean clones still produce an APK.
//
// The gradle rewriting itself is a pure, dependency-free function in
// ./release-signing-transform.js (unit-tested by test/build-config.test.mjs);
// this plugin just applies it to android/app/build.gradle during prebuild.

const { withAppBuildGradle } = require('@expo/config-plugins')

const { applyReleaseSigning } = require('./release-signing-transform')

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') {
      console.warn('[with-release-signing] app/build.gradle is not Groovy; release signing not applied.')
      return cfg
    }
    cfg.modResults.contents = applyReleaseSigning(cfg.modResults.contents)
    return cfg
  })
}

// Also exported for tests and reuse; the transform has no dependencies.
module.exports.applyReleaseSigning = applyReleaseSigning
