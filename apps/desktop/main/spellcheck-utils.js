// Pure helpers for spell checking.
// No Electron imports, so they are unit tested in Node
// (apps/desktop/test/spellcheck-utils.test.mjs). main.js maps the results onto
// Electron Menu items, sessions and protocol handlers.
'use strict'

const path = require('path')

const MAX_SUGGESTIONS = 5

/**
 * Descriptors for the editor right-click menu, built from the `params` of the
 * webContents 'context-menu' event. Returns [] when no menu should be shown
 * (not an editable target, or an image: the renderer owns the image menu).
 *
 * Descriptor shapes:
 *   { type: 'suggestion', label, word }   replaceMisspelling(label)
 *   { type: 'action', id, label, word }   id: 'addToDictionary' | 'ignore'
 *   { type: 'separator' }
 *   { type: 'role', role, label, enabled } Cut / Copy / Paste / Select all
 *
 * No extra "spell check is off" plumbing is needed: with the spellcheck
 * attribute false Chromium creates no misspelling markers, so
 * params.misspelledWord is '' and no spelling items appear. As a second guard
 * the suggestions are only used when a misspelled word is present.
 *
 * @param {object} params   context-menu params
 * @param {{ ignored?: Set<string> }} [state]  words ignored this session
 */
function buildEditMenuTemplate(params, state = {}) {
  if (params === null || typeof params !== 'object') return []
  if (!params.isEditable || params.mediaType === 'image') return []
  const ignored = state.ignored instanceof Set ? state.ignored : new Set()
  const word = typeof params.misspelledWord === 'string' ? params.misspelledWord : ''
  const flags = params.editFlags && typeof params.editFlags === 'object' ? params.editFlags : {}
  const items = []

  if (word !== '') {
    const alreadyIgnored = ignored.has(word)
    if (!alreadyIgnored) {
      const suggestions = Array.isArray(params.dictionarySuggestions) ? params.dictionarySuggestions : []
      for (const s of suggestions.filter((x) => typeof x === 'string' && x !== '').slice(0, MAX_SUGGESTIONS)) {
        items.push({ type: 'suggestion', label: s, word })
      }
    }
    // An ignored word can still be promoted to a permanent dictionary entry.
    items.push({ type: 'action', id: 'addToDictionary', label: 'Add to dictionary', word })
    if (!alreadyIgnored) items.push({ type: 'action', id: 'ignore', label: 'Ignore', word })
    items.push({ type: 'separator' })
  }

  items.push(
    { type: 'role', role: 'cut', label: 'Cut', enabled: flags.canCut === true },
    { type: 'role', role: 'copy', label: 'Copy', enabled: flags.canCopy === true },
    { type: 'role', role: 'paste', label: 'Paste', enabled: flags.canPaste === true },
    { type: 'role', role: 'selectAll', label: 'Select all', enabled: flags.canSelectAll === true }
  )
  return items
}

function canonicalCode(code, available) {
  const lower = String(code).toLowerCase()
  return available.find((a) => a.toLowerCase() === lower) || null
}

/** Maps the OS-preferred language list onto one available spell-checker code. */
function systemDefaultLanguage(available, systemPreferred) {
  const preferred = Array.isArray(systemPreferred) ? systemPreferred : []
  for (const p of preferred) {
    if (typeof p !== 'string' || p === '') continue
    const exact = canonicalCode(p, available)
    if (exact !== null) return exact
    const primary = p.toLowerCase().split(/[-_]/)[0]
    const sameLanguage = available.find((a) => a.toLowerCase().split(/[-_]/)[0] === primary)
    if (sameLanguage !== undefined) return sameLanguage
  }
  return canonicalCode('en-US', available) || available[0] || null
}

/**
 * The language codes to hand to session.setSpellCheckerLanguages.
 * - requested codes are matched case-insensitively against `available`;
 *   unknown codes are dropped and duplicates removed;
 * - nothing left (including requested = []) means the system default,
 *   mapped to an available code;
 * - on macOS Electron ignores the call (the OS setting wins), so null means
 *   "do nothing".
 *
 * @returns {string[] | null}
 */
function resolveSpellLanguages(requested, available, systemPreferred, platform) {
  if (platform === 'darwin') return null
  const avail = Array.isArray(available) ? available.filter((a) => typeof a === 'string') : []
  const out = []
  for (const code of Array.isArray(requested) ? requested : []) {
    if (typeof code !== 'string') continue
    const canon = canonicalCode(code, avail)
    if (canon !== null && !out.includes(canon)) out.push(canon)
  }
  if (out.length > 0) return out
  const fallback = systemDefaultLanguage(avail, systemPreferred)
  return fallback === null ? [] : [fallback]
}

/** True when every entry of `requested` is a string that is an available code. */
function allKnownLanguages(requested, available) {
  return (
    Array.isArray(requested) && requested.every((c) => typeof c === 'string' && canonicalCode(c, available) !== null)
  )
}

/**
 * Resolves a peernotes-dict:// request to a bundled .bdic file name, or null.
 * Chromium asks for `<lang>-<major>-<minor>.bdic`; the file in `names` that
 * matches the language is served whatever its version suffix, so a version
 * change in Chromium never breaks offline spell checking. Only plain *.bdic
 * names are ever returned (no separators, no traversal).
 *
 * @param {string} requestUrl
 * @param {string[]} names  file names present in the dictionary directory
 * @returns {string | null}
 */
function resolveDictionaryName(requestUrl, names) {
  let pathname
  try {
    pathname = decodeURIComponent(new URL(requestUrl).pathname)
  } catch {
    return null
  }
  const base = pathname.replace(/^\/+/, '')
  if (!/^[A-Za-z0-9_-]+\.bdic$/.test(base)) return null
  const wanted = base.toLowerCase()
  const exact = names.find((n) => n.toLowerCase() === wanted)
  if (exact !== undefined) return exact
  const lang = (/^(.+?)-\d+-\d+\.bdic$/.exec(wanted) || [])[1]
  if (lang === undefined) return null
  const byLang = names.find(
    (n) => /^[A-Za-z0-9_-]+\.bdic$/.test(n) && (/^(.+?)-\d+-\d+\.bdic$/.exec(n.toLowerCase()) || [])[1] === lang
  )
  return byLang === undefined ? null : byLang
}

/**
 * Absolute path of `name` inside `dir`, or null when it would escape `dir`
 * or is not a *.bdic file. Defence in depth on top of resolveDictionaryName.
 */
function dictionaryFilePath(dir, name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_-]+\.bdic$/.test(name)) return null
  const root = path.resolve(dir)
  const full = path.resolve(root, name)
  return path.dirname(full) === root ? full : null
}

/**
 * Main-process enforcement of "privacy.webImages" (the CSP allows http(s)
 * images so the setting can work; this makes the setting binding). Only
 * http/https image requests are ever blocked; everything else (the app's own
 * file:/dev-server pages, scripts, data: images) passes. Unknown setting = block.
 *
 * @param {{ url?: string, resourceType?: string }} details  onBeforeRequest details
 * @param {unknown} webImagesOn  value of the privacy.webImages pref
 * @returns {boolean} true when the request may proceed
 */
function allowImageRequest(details, webImagesOn) {
  if (details === null || typeof details !== 'object') return true
  if (details.resourceType !== 'image') return true
  if (typeof details.url !== 'string' || !/^https?:/i.test(details.url)) return true
  return webImagesOn === true
}

// Linux always uses Hunspell; Windows falls back to it for languages the OS
// checker lacks. Both get the bundled .bdic files so nothing is downloaded.
// macOS always uses the OS checker.
function usesBundledDictionaries(platform) {
  return platform === 'linux' || platform === 'win32'
}

module.exports = {
  usesBundledDictionaries,
  allowImageRequest,
  MAX_SUGGESTIONS,
  buildEditMenuTemplate,
  resolveSpellLanguages,
  allKnownLanguages,
  resolveDictionaryName,
  dictionaryFilePath
}
