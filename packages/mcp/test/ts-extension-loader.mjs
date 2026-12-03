// Minimal ESM loader so the in-process Node test can import TypeScript source
// that uses extensionless relative imports (packages/shared uses ./tokens etc.).
// Only active while node is run with --experimental-strip-types.

import { pathToFileURL } from 'node:url'

const TS_PARENT_PATTERN = /\.ts[cm]?$/i
const RELATIVE_SPECIFIER = /^\.\.?\//
const HAS_EXTENSION = /\.[^/]+$/

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context)
  } catch (error) {
    const parentURL = context.parentURL ?? ''
    if (
      error?.code === 'ERR_MODULE_NOT_FOUND' &&
      TS_PARENT_PATTERN.test(parentURL) &&
      RELATIVE_SPECIFIER.test(specifier) &&
      !HAS_EXTENSION.test(specifier)
    ) {
      return nextResolve(`${specifier}.ts`, context)
    }
    throw error
  }
}

// Also make sure we can load .ts files by delegating to the default strip-types translator.
export async function load(url, context, nextLoad) {
  return nextLoad(url, context)
}
