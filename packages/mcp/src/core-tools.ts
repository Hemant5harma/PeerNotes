import type { Dispatcher, Connection } from './types.ts'

// No general RPC forwarding. Only the core's restricted entry point receives
// model arguments. Denied, missing and malformed targets are indistinguishable.
export const assistantTools = new Set([
  'list_spaces',
  'list_folder',
  'get_tree',
  'search_notes',
  'list_recent',
  'read_note',
  'create_note',
  'append_to_note',
  'update_note'
])
interface Core {
  assistant(tool: string, params: Record<string, unknown>, connection: Connection): Promise<unknown>
}

export function createCoreToolDispatcher(core: Core): Dispatcher {
  return {
    scoped: true,
    async handle(tool, params, connection) {
      if (connection && assistantTools.has(tool)) {
        try {
          const result = await core.assistant(tool, params, connection)
          if (connection.permissions()) return { ok: true, result }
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
