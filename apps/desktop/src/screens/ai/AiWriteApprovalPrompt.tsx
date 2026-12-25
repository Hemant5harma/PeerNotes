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
  folderName: string
  name: string
  previous: string
  text: string
  client: string
}

type Choice = 'once' | 'deny'

// Plain words for the write tools; unknown tools fall back to their name.
const ACTIONS: Record<string, string> = {
  create_note: 'create a note',
  update_note: 'update a note',
  append_to_note: 'add to a note'
}

export function describeAiAction(tool: string): string {
  return ACTIONS[tool] ?? `use “${tool}”`
}

export function AiWriteApprovalPrompt() {
  const { add: addToast } = useToasts()
  const [queue, setQueue] = useState<ApprovalRequest[]>([])
  const [busy, setBusy] = useState(false)

  useBackendEvent('mcp.saved', (data) => {
    const { client } = data as { client: string }
    addToast({ message: 'Saved the change from ' + client + '.' })
  })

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
              {head.client} wants to <strong>{describeAiAction(head.tool)}</strong>
              {space ? (
                <>
                  {' '}
                  in <strong>{space}</strong>
                </>
              ) : null}
              .
            </p>
            <p className="ai-approval-detail">
              {head.folderName} › <strong>{head.name || 'Untitled'}</strong>
            </p>
            {head.tool !== 'create_note' ? (
              <details>
                <summary>Current text</summary>
                <pre className="ai-preview-text">{head.previous}</pre>
              </details>
            ) : null}
            <strong>{head.tool === 'append_to_note' ? 'Text to add' : 'Proposed text'}</strong>
            <pre className="ai-preview-text">
              {head.tool === 'append_to_note' ? head.text.slice(head.previous.length) : head.text}
            </pre>
            <p className="ai-approval-hint">No answer in 45 seconds denies this change.</p>
          </div>
          <div className="modal-actions">
            <button className="button-secondary" disabled={busy} autoFocus onClick={() => void respond('deny')}>
              Deny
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
