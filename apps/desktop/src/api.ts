export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public details?: Record<string, unknown>
  ) {
    super(message)
  }
}

export async function call<T>(method: string, params: object = {}): Promise<T> {
  const res = await window.peernotes.invoke(method, params)
  if (!res.ok)
    throw new ApiError(res.error.code, res.error.message, (res.error as { details?: Record<string, unknown> }).details)
  return res.result as T
}

export function onEvent(cb: (name: string, data: unknown) => void): () => void {
  return window.peernotes.onEvent((m) => cb(m.name, m.data))
}
