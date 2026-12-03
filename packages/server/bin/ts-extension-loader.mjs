// Minimal ESM loader so `node packages/server/bin/peernotes-server.mjs` can run
// the TypeScript source directly under Node 24 type stripping.
//
// packages/shared (pulled in transitively via packages/mcp) uses extensionless
// relative imports (`./tokens` etc.), which plain Node ESM cannot resolve.
// This loader appends `.ts` when a `.ts` parent does an extensionless relative
// import, and otherwise delegates to the default resolver.
//
// Keep in sync with packages/mcp/test/ts-extension-loader.mjs.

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

export async function load(url, context, nextLoad) {
  return nextLoad(url, context)
}
