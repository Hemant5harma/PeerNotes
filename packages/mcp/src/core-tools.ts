import type { Dispatcher, Connection } from './types.ts'
import { InkBook } from '../../shared/src/ink.ts'
import { canReadHandwriting } from './permissions.ts'
import { renderPage } from './handwriting.ts'

// No general RPC forwarding. Only the core's restricted entry point receives
// model arguments. Denied, missing and malformed targets are indistinguishable.
export const assistantTools = new Set([
  'list_spaces',
  'list_folder',
  'get_tree',
  'search_notes',
  'list_recent',
  'read_note',
  'read_handwriting_page',
  'create_note',
  'append_to_note',
  'update_note'
])
interface Core {
  assistant(
    tool: string,
    params: Record<string, unknown>,
    connection: Connection & { InkBook?: typeof InkBook }
  ): Promise<unknown>
}

// Only a user-initiated AI writing request in desktop main calls this.
// The MCP tool below requires its own connection grant on every request.
export async function readWritingPage(
  core: { writingPage(args: Record<string, unknown>, parser: typeof InkBook): Promise<unknown> },
  { spaceId, noteId, pageNumber }: { spaceId: string; noteId: string; pageNumber: number }
) {
  return renderPage(await core.writingPage({ spaceId, noteId, pageNumber }, InkBook))
}

export function createCoreToolDispatcher(core: Core): Dispatcher {
  return {
    scoped: true,
    async handle(tool, params, connection) {
      if (connection && assistantTools.has(tool)) {
        try {
          if (tool === 'read_handwriting_page') {
            if (canReadHandwriting(connection.permissions())) {
              const page = await core.assistant(tool, params, { ...connection, InkBook })
              // Return only rendered pixels, even to the in-process dispatcher.
              if (canReadHandwriting(connection.permissions())) return { ok: true, result: renderPage(page) }
            }
          } else {
            const result = await core.assistant(tool, params, connection)
            if (connection.permissions()) return { ok: true, result }
          }
        } catch (err) {
          const code = (err as { code?: string })?.code
          const messages: Record<string, string> = {
            DESTINATION_REQUIRED: 'Choose a writable folder from get_tree.',
            APPROVAL_DENIED: 'Change declined.',
            APPROVAL_TIMEOUT: 'Approval timed out.',
            CONFLICT: 'Read the note again or edit it in PeerNotes.'
          }
          if (code && Object.hasOwn(messages, code)) return { ok: false, error: { code, message: messages[code] } }
        }
      }
      return { ok: false, error: { code: 'NOT_FOUND', message: 'Item unavailable' } }
    }
  }
}
