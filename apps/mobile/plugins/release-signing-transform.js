// Pure android/app/build.gradle transform for local release signing.
//
// PeerNotes builds Android locally: `npx expo prebuild --platform android
// --clean` then `cd android && ./gradlew assembleRelease` - no EAS, no hosted
// build service. Release signing comes from the gitignored
// `android/keystore.properties` (storeFile, storePassword, keyAlias,
// keyPassword), which each maintainer creates locally; the file never enters
// the repository, and neither do its values.
//
// applyReleaseSigning(gradleSource) takes the build.gradle text and returns
// the patched text:
//   a) near the top, after the apply-plugin/plugins block, it loads
//      keystore.properties from the android root dir into a Properties object
//      when the file exists;
//   b) a `release { ... }` signingConfig is added inside `signingConfigs`,
//      populated only when the properties file exists;
//   c) buildTypes.release's `signingConfig signingConfigs.debug` becomes
//      `signingConfig keystorePropertiesFile.exists() ? signingConfigs.release
//      : signingConfigs.debug`, so clean clones without a keystore still
//      produce an installable APK with debug signing.
//
// The MARKER comment makes the transform idempotent: a second run is a no-op.
// with-release-signing.js applies this through withAppBuildGradle; this file
// must stay dependency-free because test/build-config.test.mjs unit-tests it
// directly, without a node_modules tree.

const MARKER = '// @peernotes/release-signing'

// Inserted after the header; `keystorePropertiesFile` is what the
// buildTypes.release ternary (c) refers to.
const LOADER = [
  MARKER + ': release keystore settings live in the gitignored',
  '// android/keystore.properties; without it release builds fall back to debug signing.',
  'def keystorePropertiesFile = rootProject.file("keystore.properties")',
  'def keystoreProperties = new Properties()',
  'if (keystorePropertiesFile.exists()) {',
  '    keystoreProperties.load(new FileInputStream(keystorePropertiesFile))',
  '}'
].join('\n')

function releaseSigningBlock(indent) {
  return [
    indent + 'release {',
    indent + '    if (keystorePropertiesFile.exists()) {',
    indent + "        storeFile file(keystoreProperties['storeFile'])",
    indent + "        storePassword keystoreProperties['storePassword']",
    indent + "        keyAlias keystoreProperties['keyAlias']",
    indent + "        keyPassword keystoreProperties['keyPassword']",
    indent + '    }',
    indent + '}'
  ].join('\n')
}

function matchingBrace(src, openIndex) {
  let depth = 0
  for (let i = openIndex; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function endOfLine(src, from) {
  const nl = src.indexOf('\n', from)
  return nl === -1 ? src.length : nl + 1
}

// Index of the first character after the file header: the leading
// `apply plugin:`/`apply from:` statements, a `plugins { ... }` block,
// comments and blank lines.
function headerEndIndex(src) {
  const n = src.length
  let i = 0
  while (i < n) {
    const lineEnd = src.indexOf('\n', i)
    const end = lineEnd === -1 ? n : lineEnd
    const line = src.slice(i, end).trim()
    if (line === '' || line.startsWith('//')) {
      i = end + 1
    } else if (line.startsWith('/*')) {
      const close = src.indexOf('*/', i)
      if (close === -1) return i
      i = endOfLine(src, close + 2)
    } else if (/^apply (plugin|from)\s*:/.test(line)) {
      i = end + 1
    } else if (/^plugins\s*\{/.test(line)) {
      const open = src.indexOf('{', i)
      const close = open === -1 ? -1 : matchingBrace(src, open)
      if (close === -1) return i
      i = endOfLine(src, close + 1)
    } else {
      return i
    }
  }
  return i
}

const SIGNINGCONFIGS_RE = /^[ \t]*signingConfigs[ \t]*\{/m
const ANDROID_RE = /^[ \t]*android[ \t]*\{/m

// (b): put a release signingConfig inside `signingConfigs { ... }`. If the
// template ever ships without that block, create it right after `android {`
// so future Expo SDKs keep working.
function insertReleaseSigningConfig(src) {
  const existing = SIGNINGCONFIGS_RE.exec(src)
  if (existing) {
    const indent = existing[0].slice(0, existing[0].indexOf('signingConfigs'))
    const at = endOfLine(src, existing.index + existing[0].length - 1)
    return src.slice(0, at) + releaseSigningBlock(indent + '    ') + '\n' + src.slice(at)
  }
  const android = ANDROID_RE.exec(src)
  if (!android) return src
  const indent = android[0].slice(0, android[0].indexOf('android'))
  const at = endOfLine(src, android.index + android[0].length - 1)
  const block = [indent + '    signingConfigs {', releaseSigningBlock(indent + '        '), indent + '    }'].join('\n')
  return src.slice(0, at) + block + '\n' + src.slice(at)
}

const BUILDTYPES_RE = /^[ \t]*buildTypes[ \t]*\{/m
const RELEASE_RE = /^[ \t]*release[ \t]*\{/m
const DEBUG_SIGNING_RE = /signingConfig([ \t]*=[ \t]*|[ \t]+)signingConfigs\.debug/
const RELEASE_SIGNING = 'signingConfig$1keystorePropertiesFile.exists() ? signingConfigs.release : signingConfigs.debug'

// (c): retarget only the release buildType's signingConfig. The debug
// buildType keeps plain `signingConfig signingConfigs.debug`.
function pointReleaseAtKeystore(src) {
  const buildTypes = BUILDTYPES_RE.exec(src)
  if (!buildTypes) return src
  const btOpen = src.indexOf('{', buildTypes.index + buildTypes[0].length - 1)
  const btClose = btOpen === -1 ? -1 : matchingBrace(src, btOpen)
  if (btClose === -1) return src
  const release = RELEASE_RE.exec(src.slice(btOpen, btClose))
  if (!release) return src
  const rOpen = btOpen + release.index + release[0].length - 1
  const rClose = matchingBrace(src, rOpen)
  if (rClose === -1) return src
  const block = src.slice(rOpen, rClose)
  if (!DEBUG_SIGNING_RE.test(block)) return src
  return src.slice(0, rOpen) + block.replace(DEBUG_SIGNING_RE, RELEASE_SIGNING) + src.slice(rClose)
}

function applyReleaseSigning(gradleSource) {
  if (gradleSource.includes(MARKER)) return gradleSource
  let src = gradleSource
  const at = headerEndIndex(src)
  src = src.slice(0, at) + LOADER + '\n\n' + src.slice(at)
  src = insertReleaseSigningConfig(src)
  src = pointReleaseAtKeystore(src)
  return src
}

module.exports = { applyReleaseSigning }
