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
//   5. repo rules
import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import { defineConfig, globalIgnores } from 'eslint/config'
import tseslint from 'typescript-eslint'

const JS_FILES = ['**/*.js', '**/*.cjs', '**/*.mjs']
const TS_FILES = ['**/*.ts', '**/*.tsx']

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
    'apps/desktop/main/assistants/**',
    'apps/desktop/main/mcp-lib.cjs',
    'apps/desktop/main/ai-lib.cjs',
    'apps/desktop/resources/dictionaries/',
    'docs/',
    // Local git worktrees created by Claude Code sessions (other checkouts of this repo)
    '.claude/worktrees/'
  ]),

  { linterOptions: { reportUnusedDisableDirectives: 'error' } },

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
      'react-hooks/exhaustive-deps': 'error'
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
  }
])
