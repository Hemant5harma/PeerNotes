// Thin RPC wrapper over the Bare worklet backend. Mobile counterpart of the
// desktop `apps/desktop/src/api.ts`: the same
// `ApiError` shape and `call`/`onEvent` surface, routed through `backend.call`
// instead of the Electron preload bridge.

import { backend } from './backend'

export { ApiError, backend } from './backend'
export type { CallOptions } from './backend'

export async function call<T = unknown>(
  method: string,
  params: object = {},
  opts?: { timeoutMs?: number }
): Promise<T> {
  return backend.call<T>(method, params, opts)
}

export function onEvent(cb: (name: string, data?: unknown) => void): () => void {
  return backend.onEvent(cb)
}
