const path = require('path')

const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)

// Allow importing the bare-pack bundle wrapper (bundle/app.bundle.mjs), whose
// default export is the bundled Bare backend as a string. The wrapper itself is
// plain ESM that Metro can parse; the Bare code inside the string never runs in
// React Native.
if (!config.resolver.sourceExts.includes('mjs')) {
  config.resolver.sourceExts.push('mjs')
}

// The Bare backend sources (backend/worklet.js and its stubs) run
// inside the Bare worklet, not in React Native. Make sure Metro never pulls
// them into the RN bundle.
const backendDir = path.resolve(__dirname, 'backend')
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const backendSource = '^' + backendDir.split(path.sep).map(escapeRegExp).join('[/\\\\]') + '([/\\\\].*)?$'

// Expo CLI combines every blockList entry into a single RegExp and requires
// identical flags on all of them, so mirror the flags of the existing entries
// (Expo SDK 58 defaults to a flat RegExp[] with no flags).
const existing = config.resolver.blockList
const existingFlags = existing == null ? '' : Array.isArray(existing) ? (existing[0]?.flags ?? '') : existing.flags

const backendPattern = new RegExp(backendSource, existingFlags)

config.resolver.blockList = Array.isArray(existing)
  ? [...existing, backendPattern] // keep the defaults, append ours — must stay flat
  : existing != null
    ? [existing, backendPattern]
    : backendPattern

module.exports = config
