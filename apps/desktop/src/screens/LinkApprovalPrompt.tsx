// Approval prompt for incoming link requests (device linking and "Ask me to
// approve" space invites). Mounted once, globally, in App.

import React, { useCallback, useState } from 'react'
import { call } from '../api'
import * as Dialog from '@radix-ui/react-dialog'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { useToasts } from '../hooks/useToasts'
import { userMessage } from '../labels'
import type { SpaceRole } from '../types'

type LinkRequest = {
  linkId: string
  requestId: string
  spaceId: string
  deviceLabel: string
  displayName?: string
  account: boolean
  spaceName?: string
  role: SpaceRole
}

export function LinkApprovalPrompt() {
  const { add: addToast } = useToasts()
  const [queue, setQueue] = useState<LinkRequest[]>([])
  const [busy, setBusy] = useState(false)

  useBackendEvent('link.request', (data) => {
    const req = data as LinkRequest | null
    if (!req || !req.linkId || !req.requestId) return
    setQueue((q) => (q.some((r) => r.requestId === req.requestId) ? q : [...q, req]))
  })

  useBackendEvent('link.request-ended', (data) => {
    const requestId = (data as Partial<LinkRequest> | null)?.requestId
    if (requestId) setQueue((q) => q.filter((r) => r.requestId !== requestId))
  })

  useBackendEvent('link.ended', (data) => {
    const linkId = (data as { linkId?: string } | null)?.linkId
    if (!linkId) return
    setQueue((q) => q.filter((r) => r.linkId !== linkId))
  })

  const head = queue[0]

  const respond = useCallback(
    async (allow: boolean) => {
      if (!head || busy) return
      setBusy(true)
      try {
        await call('link.respond', { linkId: head.linkId, requestId: head.requestId, allow })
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

  const who = head.displayName || 'Someone'
  const role = head.role === 'admin' ? 'Admin' : head.role === 'editor' ? 'Editor' : 'Viewer'
  // A Radix dialog, not the plain Modal: Settings (where "Add a device" lives)
  // is a Radix modal that blocks pointer events outside its own layers, so only
  // a newer Radix layer stays on top and clickable while Settings is open.
  return (
    <Dialog.Root
      key={head.requestId}
      open
      onOpenChange={(open) => {
        if (!open) void respond(false)
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay link-approval-overlay" />
        <Dialog.Content
          className="modal link-approval"
          aria-describedby="link-approval-desc"
          // Only the buttons, × and Esc answer. Focus or clicks landing outside
          // (e.g. Settings' focus trap reclaiming focus) must not deny the request.
          onInteractOutside={(e) => e.preventDefault()}
          onFocusOutside={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
        >
          <div className="modal-header">
            <Dialog.Title className="modal-title">
              {head.account ? 'Add this device to your account?' : 'Let someone join?'}
            </Dialog.Title>
            <Dialog.Close asChild>
              <button className="modal-close button-ghost" aria-label="Close">
                ×
              </button>
            </Dialog.Close>
          </div>
          <div className="modal-body" id="link-approval-desc">
            {head.account ? (
              <p>
                {head.deviceLabel || 'Unnamed device'} wants to be added as one of YOUR devices. Only allow this if it
                is your own device.
              </p>
            ) : (
              <p>
                {who} ({head.deviceLabel || 'Unnamed device'}) wants to join “{head.spaceName || 'a shared space'}” as{' '}
                {role}.
              </p>
            )}
          </div>
          <div className="modal-actions">
            <button className="button-secondary" disabled={busy} onClick={() => void respond(false)}>
              Deny
            </button>
            <button className="button-primary" disabled={busy} onClick={() => void respond(true)}>
              Allow
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
