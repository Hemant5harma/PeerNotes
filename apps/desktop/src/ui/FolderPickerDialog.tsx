import React, { useEffect } from 'react'
import { Folder } from '../types'

export interface FolderPickerDialogProps {
  open: boolean
  title?: string
  folders: Folder[]
  onSelect: (folderId: string) => void
  onCancel: () => void
}

export function FolderPickerDialog({ open, title, folders, onSelect, onCancel }: FolderPickerDialogProps) {
  // Esc closes the picker like every other dialog.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onCancel])

  if (!open) return null

  const visible = folders
    .filter((f) => !f.deleted)
    .sort((a, b) => (a.name || 'Untitled').localeCompare(b.name || 'Untitled', undefined, { sensitivity: 'base' }))

  return (
    <div
      className="modal-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal-header">
          <h2 className="modal-title">{title ?? 'Move note to folder'}</h2>
          <button className="modal-close button-ghost" onClick={onCancel} aria-label="Close">
            ×
          </button>
        </div>
        <div className="modal-body">
          {visible.length === 0 ? (
            <div className="empty-state">No folders</div>
          ) : (
            <div className="folder-picker-list">
              {visible.map((f) => (
                <button
                  key={f.folderId}
                  className="folder-picker-item"
                  data-folder-id={f.folderId}
                  onClick={() => onSelect(f.folderId)}
                >
                  {f.name || 'Untitled'}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="modal-actions">
          <button className="button-secondary" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
