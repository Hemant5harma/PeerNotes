#!/usr/bin/env node
// Thin entrypoint for the `peernotes-server` CLI. Registers the extensionless
// TypeScript import loader (needed because packages/shared uses `./tokens`
// style imports) before loading the real CLI, then hands off to src/cli.ts.
import { register } from 'node:module'

register(new URL('./ts-extension-loader.mjs', import.meta.url).toString())

// src/cli.ts runs its own main() at import time.
await import('../src/cli.ts')
