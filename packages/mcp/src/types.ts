export interface Dispatcher {
  handle(
    method: string,
    params: Record<string, unknown>
  ): Promise<{ ok: true; result: unknown } | { ok: false; error: { code: string; message: string } }>
}
