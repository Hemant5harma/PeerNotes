// SPDX-License-Identifier: Apache-2.0
//
// ESLint flat config for the whole workspace. Run from the repo root: `npm run lint`.
//
// Layers, in order:
//   1. ignores: generated, vendored and non-source directories
//   2. JS recommended for every .js/.cjs/.mjs and TS recommended (not type-aware,
//      for speed) for every .ts/.tsx
//   3. per-area language options: module system and globals
//   4. react-hooks for the two React apps and the editor
//   5. repo rules and the "ratchet" list: rules downgraded to warnings because they
//      have many existing hits; raise each to "error" once it is at zero.
import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import { defineConfig, globalIgnores } from 'eslint/config'
import tseslint from 'typescript-eslint'

const JS_FILES = ['**/*.js', '**/*.cjs', '**/*.mjs']
const TS_FILES = ['**/*.ts', '**/*.tsx']

// Files that still contain an empty catch block (Phase 6 replaces them with a
// logging helper). Remove a file from this list when its catches are commented.
const LEGACY_EMPTY_CATCH = [
  'apps/desktop/main/main.js',
  'apps/desktop/main/preload.js',
  'apps/mobile/backend/worklet.js',
  'apps/mobile/src/backend.ts',
  'apps/mobile/src/foreground.ts',
  'apps/mobile/src/selectedSpace.ts',
  'apps/mobile/src/settings.tsx',
  'apps/mobile/src/storage.ts',
  'packages/core/lib/account-manager.js',
  'packages/core/lib/apply.js',
  'packages/core/lib/backup/index.js',
  'packages/core/lib/backup/restore.js',
  'packages/core/lib/backup/runner.js',
  'packages/core/lib/core.js',
  'packages/core/lib/fsx.js',
  'packages/core/lib/identity-store.js',
  'packages/core/lib/presence.js',
  'packages/core/lib/space.js',
  'packages/core/test/link.test.js',
  'packages/mcp/src/http.ts',
  'packages/server/src/commands/run.ts',
  'packages/server/src/runtime.ts',
  'scripts/licenses.mjs'
]

// Globals provided by the Bare runtime (packages/core runs on Node and Bare;
// the mobile worklet runs on Bare only).
const bareGlobals = { Bare: 'readonly', BareKit: 'readonly' }

export default defineConfig([
  globalIgnores([
    '**/node_modules/',
    '**/dist/',
    '**/release/',
    '**/bundle/',
    '**/build/',
    '**/coverage/',
    '**/.expo/',
    'apps/mobile/android/',
    'apps/mobile/ios/',
    'apps/mobile/src/generated/',
    // Built output of scripts/build-mcp.mjs
    'apps/desktop/main/mcp-lib.cjs',
    'apps/desktop/resources/dictionaries/',
    'docs/',
    // Local git worktrees created by Claude Code sessions (other checkouts of this repo)
    '.claude/worktrees/'
  ]),

  { linterOptions: { reportUnusedDisableDirectives: 'warn' } },

  // --- JavaScript ---------------------------------------------------------
  {
    files: JS_FILES,
    ...js.configs.recommended
  },
  // CommonJS by default for .js (every package.json without "type": "module" and
  // every .js file in this repo is CommonJS) and .cjs.
  {
    files: ['**/*.js', '**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node } }
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { sourceType: 'module', globals: { ...globals.node } }
  },
  // Core runs on Node and on Bare.
  {
    files: ['packages/core/**/*.js'],
    languageOptions: { globals: { ...globals.node, ...bareGlobals } }
  },
  // Mobile: the Bare worklet and its Node-module stubs; Metro/Expo config is Node.
  {
    files: ['apps/mobile/backend/**/*.{js,cjs}'],
    languageOptions: { globals: { ...globals.node, ...bareGlobals } }
  },
  // Desktop renderer-side test helper
  {
    files: ['apps/desktop/test/**/*.cjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } }
  },

  // --- TypeScript ---------------------------------------------------------
  {
    files: TS_FILES,
    extends: [tseslint.configs.recommended]
  },
  // Node-side TypeScript (run by Node's native type stripping or bundled for Node)
  {
    files: ['packages/{mcp,server,shared}/**/*.ts'],
    languageOptions: { globals: { ...globals.node } }
  },
  // Browser-side TypeScript: the desktop renderer, the editor, the mobile app
  // (React Native adds a few globals on top of the browser ones).
  {
    files: ['apps/desktop/src/**/*.{ts,tsx}', 'packages/editor/**/*.{ts,tsx}', 'apps/mobile/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } }
  },
  {
    files: ['apps/mobile/**/*.{ts,tsx}'],
    languageOptions: { globals: { __DEV__: 'readonly' } }
  },

  // --- React hooks --------------------------------------------------------
  // Only the two classic rules. The plugin's "recommended" preset (v7) also
  // switches on the React Compiler rules (purity, refs, set-state-in-effect, ...),
  // which is a separate decision.
  {
    files: ['apps/desktop/src/**/*.{ts,tsx}', 'apps/mobile/**/*.{ts,tsx}', 'packages/editor/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn'
    }
  },

  // --- Repo rules ---------------------------------------------------------
  {
    files: [...JS_FILES, ...TS_FILES],
    rules: {
      // An empty catch hides failures. A comment inside the block says why it is
      // safe to ignore and also satisfies the rule.
      'no-empty': ['error', { allowEmptyCatch: false }]
    }
  },

  // --- Ratchet ------------------------------------------------------------
  // Existing violations that are not fixed yet (see design.md for the counts).
  // The rule stays an error everywhere else, so new code is held to it.
  {
    files: LEGACY_EMPTY_CATCH,
    rules: { 'no-empty': ['warn', { allowEmptyCatch: false }] }
  },
  // Downgraded: too many existing hits to fix without a wide diff. Scoped to the
  // file kinds where the rule is already on (setting a severity alone would also
  // switch a rule on where typescript-eslint turns it off).
  {
    files: JS_FILES,
    rules: {
      'no-unused-vars': 'warn',
      // Intentional: sanitisers strip control characters.
      'no-control-regex': 'warn',
      'no-useless-assignment': 'warn',
      // Adding { cause } changes the thrown error object; left for a reviewed change.
      'preserve-caught-error': 'warn'
    }
  },
  {
    files: TS_FILES,
    rules: {
      '@typescript-eslint/no-unused-vars': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn'
    }
  }
])
