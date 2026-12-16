// Adapter between the packages/mcp tool names (read_note, update_note, ...)
// and the real v2 dispatcher RPCs (notes.get, notes.updateText, ...).
// packages/mcp calls dispatcher.handle(<tool name>, args); this object is the
// dispatcher it gets. Permission checks live in packages/mcp (per space), so
// this layer only translates. Every text edit is recorded as an AI version
// (author 'ai', see docs/developers/note-history.md).

import type { Dispatcher } from './types.ts'

// Node global used by read_attachment_text. packages/mcp has no @types/node
// (the .ts source runs directly under Node type stripping), so declare the
// one global this file needs.
declare const Buffer: {
  from(
    data: string,
    encoding: string
  ): { length: number; includes(byte: number): boolean; toString(encoding: string): string }
}

type CoreResult = { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } }

// The MCP layer (server.ts) validates every tool's arguments with zod before
// dispatching here, so the adapter reads fields without re-validating.
interface ToolParams {
  spaceId?: string
  noteId?: string
  folderId?: string
  parentId?: string
  query?: string
  heading?: string
  name?: string
  body?: string
  text?: string
  find?: string
  replace?: string
  limit?: number
  pinned?: boolean
  versionId?: string
  hash?: string
}

interface TransformResult {
  text?: string
  error?: string
}

const AI_LABEL = 'Edited by AI (MCP)'
const NOT_SUPPORTED: CoreResult = {
  ok: false,
  error: { code: 'NOT_SUPPORTED', message: 'This tool is not available in PeerNotes desktop yet' }
}
const fail = (code: string, message: string): CoreResult => ({ ok: false, error: { code, message } })
const ok = (result: unknown): CoreResult => ({ ok: true, result })

// B6: write tools whose core RPC resolves on append but can still be dropped
// later by the core's apply step (viewer role, unknown folder, folder cycle). These get a
// pre-check before dispatch so the MCP tool reports a real error instead of a
// silent success.
const WRITE_TOOLS = new Set([
  'create_note',
  'update_note',
  'append_to_note',
  'insert_under_heading',
  'replace_in_note',
  'rename_note',
  'move_note',
  'pin_note',
  'delete_note',
  'restore_version',
  'create_folder',
  'rename_folder',
  'move_folder',
  'get_daily_note' // creates the Daily folder / today's note when missing
])

const MAX_TEXT_BYTES = 1024 * 1024

/** True when an attachment's size metadata already exceeds the text-read limit. */
export function isOverTextLimit(size: unknown): boolean {
  return typeof size === 'number' && size > MAX_TEXT_BYTES
}

export function createCoreToolDispatcher(coreDispatcher: Dispatcher): Dispatcher {
  const rpc = (method: string, params: Record<string, unknown>) => coreDispatcher.handle(method, params)

  async function getNote(p: ToolParams): Promise<CoreResult> {
    const res = await rpc('notes.get', { spaceId: p.spaceId, noteId: p.noteId })
    if (!res.ok) return res
    const { ydoc, ...rest } = res.result as Record<string, unknown>
    void ydoc // the Yjs state is binary noise for an AI client
    return ok(rest)
  }

  // B6: pre-checks run with read RPCs before a write, so a write the core would
  // silently drop is reported as a tool error instead of a success.

  // The core's apply step drops content edits by a viewer device (and any edit on a
  // read-only space) after `space.write` has already resolved. Report it up front.
  async function assertWritableSpace(spaceId: string | undefined): Promise<CoreResult | null> {
    const res = await rpc('spaces.list', {})
    if (!res.ok) return res
    const space = (res.result as Array<Record<string, unknown>>).find((s) => s.spaceId === spaceId)
    if (!space) return null // let the core report 'Space not found'
    if (space.role === 'viewer' || space.writable === false) {
      return fail('NOT_WRITABLE', 'This space is read-only for this device')
    }
    return null
  }

  // create_note / move_note with an explicit folderId: the core's apply step returns
  // 'unknown-folder' after append. Verify the folder is live first.
  async function assertFolderExists(
    spaceId: string | undefined,
    folderId: string | undefined
  ): Promise<CoreResult | null> {
    if (!folderId) return null
    const res = await rpc('folders.list', { spaceId })
    if (!res.ok) return res
    const folders = res.result as Array<Record<string, unknown>>
    if (!folders.some((f) => f.folderId === folderId && !f.deleted)) {
      return fail('NOT_FOUND', 'Folder not found')
    }
    return null
  }

  // move_folder: refuse moving a folder into itself or one of its descendants
  // (the core's apply step would reject it as 'cycle' after append). Walks parents.
  async function assertMoveFolderValid(
    spaceId: string | undefined,
    folderId: string,
    parentId: string
  ): Promise<CoreResult | null> {
    const res = await rpc('folders.list', { spaceId })
    if (!res.ok) return res
    const folders = (res.result as Array<Record<string, unknown>>).filter((f) => !f.deleted)
    if (!folders.some((f) => f.folderId === folderId)) return fail('NOT_FOUND', 'Folder not found')
    if (parentId !== null && parentId !== undefined && parentId !== '' && !folders.some((f) => f.folderId === parentId))
      return fail('NOT_FOUND', 'Parent folder not found')
    const parentOf = new Map<string, string | null>()
    for (const f of folders) parentOf.set(f.folderId as string, (f.parentId as string | null) ?? null)
    let cur: string | null = parentId || null
    const seen = new Set<string>()
    while (cur !== null) {
      if (seen.has(cur) || cur === folderId) {
        return fail('INVALID_INPUT', 'Cannot move a folder into itself or one of its descendants')
      }
      seen.add(cur)
      cur = parentOf.get(cur) ?? null
    }
    return null
  }

  // Read the body, transform it, write it back as an 'ai' version.
  async function editBody(p: ToolParams, transform: (body: string) => TransformResult): Promise<CoreResult> {
    // Compare-and-swap: core rejects with CONFLICT if the note changed after our
    // read; re-read and re-apply. This protects the transform-based tools
    // (append, insert, replace). update_note is an intentional full replace, so
    // its retry writes the same body and a concurrent edit is replaced by design.
    let res: CoreResult = fail('CONFLICT', 'Note changed since it was read')
    for (let attempt = 0; attempt < 5; attempt++) {
      const cur = await getNote(p)
      if (!cur.ok) return cur
      const note = cur.result as { body?: unknown }
      const body = typeof note.body === 'string' ? note.body : ''
      const next = transform(body)
      if (next.error) return fail('INVALID_INPUT', next.error)
      res = await rpc('notes.updateText', {
        spaceId: p.spaceId,
        noteId: p.noteId,
        text: next.text,
        expectedText: body,
        author: 'ai',
        label: AI_LABEL
      })
      if (res.ok) return ok({ noteId: p.noteId })
      if (res.error?.code !== 'CONFLICT') return res
    }
    return res
  }

  function sectionBounds(body: string, heading: string): { lines: string[]; start: number; end: number } | null {
    const lines = body.split('\n')
    const want = heading
      .trim()
      .replace(/^#+\s*/, '')
      .toLowerCase()
    let start = -1
    let level = 0
    for (let i = 0; i < lines.length; i++) {
      const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(lines[i])
      if (start === -1) {
        if (m && m[2].toLowerCase() === want) {
          start = i
          level = m[1].length
        }
      } else if (m && m[1].length <= level) {
        return { lines, start, end: i }
      }
    }
    return start === -1 ? null : { lines, start, end: lines.length }
  }

  async function allNotes(spaceId: string | undefined): Promise<CoreResult> {
    const res = await rpc('notes.list', { spaceId })
    return res.ok ? ok((res.result as Array<Record<string, unknown>>).filter((n) => !n.deleted)) : res
  }

  async function firstRootFolder(spaceId: string | undefined): Promise<CoreResult> {
    const res = await rpc('folders.list', { spaceId })
    if (!res.ok) return res
    const root = (res.result as Array<Record<string, unknown>>).find((f) => !f.deleted && f.parentId === null)
    if (root) return ok(root.folderId)
    const made = await rpc('folders.create', { spaceId, name: 'Notes', parentId: null })
    return made.ok ? ok((made.result as { folderId: unknown }).folderId) : made
  }

  const tools: Record<string, (p: ToolParams) => Promise<CoreResult>> = {
    async get_tree(p) {
      const [folders, notes] = await Promise.all([rpc('folders.list', { spaceId: p.spaceId }), allNotes(p.spaceId)])
      if (!folders.ok) return folders
      if (!notes.ok) return notes
      return ok({
        folders: (folders.result as Array<Record<string, unknown>>)
          .filter((f) => !f.deleted)
          .map((f) => ({ folderId: f.folderId, parentId: f.parentId, name: f.name })),
        notes: (notes.result as Array<Record<string, unknown>>).map((n) => ({
          noteId: n.noteId,
          folderId: n.folderId,
          name: n.name
        }))
      })
    },
    async list_folder(p) {
      const folderId = p.folderId || null
      const [folders, notes] = await Promise.all([rpc('folders.list', { spaceId: p.spaceId }), allNotes(p.spaceId)])
      if (!folders.ok) return folders
      if (!notes.ok) return notes
      return ok({
        folders: (folders.result as Array<Record<string, unknown>>)
          .filter((f) => !f.deleted && (f.parentId || null) === folderId)
          .map((f) => ({ folderId: f.folderId, name: f.name })),
        notes: (notes.result as Array<Record<string, unknown>>)
          .filter((n) => (n.folderId || null) === folderId)
          .map((n) => ({ noteId: n.noteId, folderId: n.folderId, name: n.name, excerpt: n.excerpt }))
      })
    },
    async search_notes(p) {
      const res = await rpc('search.query', { spaceId: p.spaceId, query: p.query })
      if (!res.ok) return res
      const notes = await allNotes(p.spaceId)
      if (!notes.ok) return notes
      const byId = new Map<string, Record<string, unknown>>(
        (notes.result as Array<Record<string, unknown>>).map((n) => [n.noteId as string, n])
      )
      return ok(
        (res.result as { noteIds: string[] }).noteIds
          .filter((id) => byId.has(id))
          .slice(0, 50)
          .map((id) => ({ noteId: id, name: byId.get(id)!.name, excerpt: byId.get(id)!.excerpt }))
      )
    },
    read_note: getNote,
    async read_note_section(p) {
      const cur = await getNote(p)
      if (!cur.ok) return cur
      const note = cur.result as { body?: unknown }
      const b = sectionBounds((note.body as string) || '', p.heading as string)
      if (!b) return fail('NOT_FOUND', 'Heading not found')
      return ok({ noteId: p.noteId, heading: p.heading, text: b.lines.slice(b.start, b.end).join('\n') })
    },
    async get_outgoing_links(p) {
      const cur = await getNote(p)
      if (!cur.ok) return cur
      const note = cur.result as { body?: unknown }
      const links: string[] = []
      for (const m of ((note.body as string) || '').matchAll(/\[\[([^\]|#\n]+)(?:[#|][^\]\n]*)?\]\]/g))
        links.push(m[1].trim())
      return ok([...new Set(links)])
    },
    async list_recent(p) {
      const notes = await allNotes(p.spaceId)
      if (!notes.ok) return notes
      const sorted = [...(notes.result as Array<Record<string, unknown>>)].sort(
        (a, b) => ((b.updatedAt as number) || 0) - ((a.updatedAt as number) || 0)
      )
      return ok(
        sorted
          .slice(0, p.limit || 10)
          .map((n) => ({ noteId: n.noteId, folderId: n.folderId, name: n.name, updatedAt: n.updatedAt }))
      )
    },
    get_daily_note(p) {
      return rpc('daily.open', { spaceId: p.spaceId })
    },
    list_versions(p) {
      return rpc('notes.history', { spaceId: p.spaceId, noteId: p.noteId })
    },
    list_attachments(p) {
      return rpc('attachments.list', { spaceId: p.spaceId })
    },
    async read_attachment_text(p) {
      // C1: check the size metadata first so an oversized blob is never loaded.
      // An unknown size could mean a blob up to maxBlobMb, so no size means no read.
      const meta = await rpc('attachments.list', { spaceId: p.spaceId })
      if (!meta.ok) return meta
      const att = (meta.result as Array<{ hash?: unknown; size?: unknown }>).find((a) => a.hash === p.hash)
      if (!att || typeof att.size !== 'number' || !Number.isSafeInteger(att.size) || att.size < 0) {
        return fail('NOT_FOUND', 'Attachment not found')
      }
      if (isOverTextLimit(att.size)) return fail('INVALID_INPUT', 'Attachment is too large to read as text')
      const res = await rpc('attachment.get', { spaceId: p.spaceId, hash: p.hash })
      if (!res.ok) return res
      const r = (res.result || {}) as { data?: unknown; name?: unknown }
      const data = typeof r.data === 'string' ? Buffer.from(r.data, 'base64') : null
      if (data === null) return fail('NOT_FOUND', 'Attachment not found')
      if (data.length > MAX_TEXT_BYTES || data.includes(0))
        return fail('INVALID_INPUT', 'Attachment is not readable as text')
      return ok({ hash: p.hash, name: r.name, text: data.toString('utf8') })
    },

    async create_note(p) {
      let folderId = p.folderId
      if (folderId) {
        const missing = await assertFolderExists(p.spaceId, folderId)
        if (missing) return missing
      } else {
        const f = await firstRootFolder(p.spaceId)
        if (!f.ok) return f
        folderId = f.result as string
      }
      return rpc('notes.createText', { spaceId: p.spaceId, folderId, name: p.name, text: p.body })
    },
    update_note(p) {
      return editBody(p, () => ({ text: p.body }))
    },
    append_to_note(p) {
      return editBody(p, (body) => ({
        text: body === '' || body.endsWith('\n') ? body + (p.text as string) : body + '\n' + (p.text as string)
      }))
    },
    insert_under_heading(p) {
      return editBody(p, (body) => {
        const b = sectionBounds(body, p.heading as string)
        if (!b) return { error: 'Heading not found' }
        const out = [...b.lines.slice(0, b.end), ...(p.text as string).split('\n'), ...b.lines.slice(b.end)]
        return { text: out.join('\n') }
      })
    },
    replace_in_note(p) {
      return editBody(p, (body) => {
        if (!body.includes(p.find as string)) return { error: 'Text to replace was not found' }
        return { text: body.split(p.find as string).join(p.replace as string) }
      })
    },
    rename_note(p) {
      return rpc('notes.rename', { spaceId: p.spaceId, noteId: p.noteId, name: p.name })
    },
    async move_note(p) {
      const missing = await assertFolderExists(p.spaceId, p.folderId)
      if (missing) return missing
      return rpc('notes.move', { spaceId: p.spaceId, noteId: p.noteId, folderId: p.folderId })
    },
    pin_note(p) {
      return rpc('notes.pin', { spaceId: p.spaceId, noteId: p.noteId, pinned: p.pinned })
    },
    delete_note(p) {
      return rpc('notes.delete', { spaceId: p.spaceId, noteId: p.noteId })
    }, // soft delete: restorable
    restore_version(p) {
      return rpc('notes.restoreVersion', { spaceId: p.spaceId, noteId: p.noteId, versionId: p.versionId })
    },
    async create_folder(p) {
      if (p.parentId) {
        const list = await rpc('folders.list', { spaceId: p.spaceId })
        if (!list.ok) return list
        const exists = (list.result as Array<Record<string, unknown>>).some(
          (f) => !f.deleted && f.folderId === p.parentId
        )
        if (!exists) return fail('NOT_FOUND', 'Parent folder not found')
      }
      return rpc('folders.create', { spaceId: p.spaceId, name: p.name, parentId: p.parentId || null })
    },
    rename_folder(p) {
      return rpc('folders.update', { spaceId: p.spaceId, folderId: p.folderId, name: p.name })
    },
    async move_folder(p) {
      const bad = await assertMoveFolderValid(p.spaceId, p.folderId as string, p.parentId as string)
      if (bad) return bad
      return rpc('folders.update', { spaceId: p.spaceId, folderId: p.folderId, parentId: p.parentId })
    }
  }

  return {
    async handle(tool: string, params: Record<string, unknown>): Promise<CoreResult> {
      const fn = Object.prototype.hasOwnProperty.call(tools, tool) ? tools[tool] : null
      if (fn === null) return NOT_SUPPORTED // tags, backlinks, appearance, templates: not on desktop yet
      try {
        const p = (params || {}) as ToolParams
        if (WRITE_TOOLS.has(tool) && p.spaceId) {
          const deny = await assertWritableSpace(p.spaceId)
          if (deny) return deny
        }
        return await fn(p)
      } catch {
        return fail('INTERNAL', 'Internal error')
      }
    }
  }
}
