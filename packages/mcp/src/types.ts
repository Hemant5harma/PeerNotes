import type { McpPermissions } from './permissions.ts'
import type { ApproveWrite } from './server.ts'

export interface Connection {
  permissions: () => McpPermissions | null
  approve?: ApproveWrite
}

export interface Dispatcher {
  scoped?: boolean
  handle(
    method: string,
    params: Record<string, unknown>,
    connection?: Connection
  ): Promise<{ ok: true; result: unknown } | { ok: false; error: { code: string; message: string } }>
}
