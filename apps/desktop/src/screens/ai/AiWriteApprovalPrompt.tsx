// "Ask before each AI change" (fix-mcp-ask-before-write). Main emits
// mcp.approval for each AI write that needs an answer; this dialog shows them
// one at a time and answers with app.mcpRespond. Mounted once, in App, like
// LinkApprovalPrompt. Esc, × and closing deny; main denies on its own after
// 45 seconds and then sends mcp.approval.ended.

import React, { useCallback, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { call } from '../../api'
import { useBackendEvent } from '../../hooks/useBackendEvent'
import { useToasts } from '../../hooks/useToasts'
import { userMessage } from '../../labels'

type ApprovalRequest = {
  requestId: string
  tool: string
  spaceId: string | null
  spaceName: string
}

type Choice = 'once' | 'always' | 'deny'

// Plain words for the write tools; unknown tools fall back to their name.
const ACTIONS: Record<string, string> = {
  create_note: 'create a note',
  update_note: 'update a note',
  append_to_note: 'add to a note',
  insert_under_heading: 'add text under a heading',
  replace_in_note: 'replace text in a note',
  rename_note: 'rename a note',
  move_note: 'move a note',
  set_note_properties: "change a note's properties",
  pin_note: 'pin or unpin a note',
  delete_note: 'delete a note',
  restore_version: 'restore an older version of a note',
  create_folder: 'create a folder',
  rename_folder: 'rename a folder',
  move_folder: 'move a folder',
  get_daily_note: "open or create today's note",
  update_settings: 'change your settings',
  create_theme: 'create a theme',
  update_theme: 'change a theme',
  apply_theme: 'switch your theme',
  create_css_snippet: 'add a CSS snippet',
  toggle_css_snippet: 'turn a CSS snippet on or off',
  set_layout: 'change the layout',
  set_shortcut: 'change a keyboard shortcut',
  create_template: 'create a template',
  create_smart_folder: 'create a smart folder'
}

export function describeAiAction(tool: string): string {
  return ACTIONS[tool] ?? `use “${tool}”`
}

export function AiWriteApprovalPrompt() {
  const { add: addToast } = useToasts()
  const [queue, setQueue] = useState<ApprovalRequest[]>([])
  const [busy, setBusy] = useState(false)

  useBackendEvent('mcp.approval', (data) => {
    const req = data as ApprovalRequest | null
    if (!req || typeof req.requestId !== 'string' || typeof req.tool !== 'string') return
    setQueue((q) => (q.some((r) => r.requestId === req.requestId) ? q : [...q, req]))
  })

  useBackendEvent('mcp.approval.ended', (data) => {
    const requestId = (data as { requestId?: string } | null)?.requestId
    if (!requestId) return
    setQueue((q) => q.filter((r) => r.requestId !== requestId))
  })

  const head = queue[0]

  const respond = useCallback(
    async (choice: Choice) => {
      if (!head || busy) return
      setBusy(true)
      try {
        await call('app.mcpRespond', { requestId: head.requestId, choice })
      } catch (e) {
        addToast({ message: userMessage(e) })
      } finally {
        setBusy(false)
        setQueue((q) => q.filter((r) => r.requestId !== head.requestId))
      }
    },
    [head, busy, addToast]
  )

  if (!head) return null

  const space = head.spaceName || (head.spaceId ? 'a space' : '')
  return (
    <Dialog.Root
      key={head.requestId}
      open
      onOpenChange={(open) => {
        if (!open) void respond('deny')
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay link-approval-overlay" />
        <Dialog.Content
          className="modal link-approval ai-approval"
          aria-describedby="ai-approval-desc"
          // Only the buttons, × and Esc answer; stray focus or clicks must not.
          onInteractOutside={(e) => e.preventDefault()}
          onFocusOutside={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
        >
          <div className="modal-header">
            <Dialog.Title className="modal-title">Allow this AI change?</Dialog.Title>
            <Dialog.Close asChild>
              <button className="modal-close button-ghost" aria-label="Close">
                ×
              </button>
            </Dialog.Close>
          </div>
          <div className="modal-body" id="ai-approval-desc">
            <p>
              An AI client wants to <strong>{describeAiAction(head.tool)}</strong>
              {space ? (
                <>
                  {' '}
                  in <strong>{space}</strong>
                </>
              ) : null}
              .
            </p>
            <p className="ai-approval-detail">
              Tool: <code>{head.tool}</code>
            </p>
            <p className="ai-approval-detail">“Always allow” stops asking for this tool on this computer.</p>
            <p className="ai-approval-hint">No answer in 45 seconds denies it. Change this in Settings → AI access.</p>
          </div>
          <div className="modal-actions">
            <button className="button-secondary" disabled={busy} autoFocus onClick={() => void respond('deny')}>
              Deny
            </button>
            <button className="button-secondary" disabled={busy} onClick={() => void respond('always')}>
              Always allow
            </button>
            <button className="button-primary" disabled={busy} onClick={() => void respond('once')}>
              Allow once
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
