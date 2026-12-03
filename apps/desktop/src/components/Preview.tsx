import React, { useMemo, useState } from 'react'

export function Preview({
  attachment,
  onClose,
  defaultOpen = false
}: {
  attachment: { name: string; mime: string; data?: string; size?: number }
  onClose?: () => void
  defaultOpen?: boolean
}) {
  const [lightboxOpen, setLightboxOpen] = useState(defaultOpen)

  const dataUrl = useMemo(() => {
    if (!attachment.data) return undefined
    return `data:${attachment.mime};base64,${attachment.data}`
  }, [attachment.data, attachment.mime])

  const sizeText = useMemo(() => {
    if (attachment.size === undefined) return null
    if (attachment.size < 1024) return `${attachment.size} B`
    if (attachment.size < 1024 * 1024) return `${(attachment.size / 1024).toFixed(1)} KB`
    return `${(attachment.size / (1024 * 1024)).toFixed(1)} MB`
  }, [attachment.size])

  if (attachment.mime.startsWith('image/')) {
    return (
      <div className="preview-root">
        {dataUrl ? (
          <>
            {!defaultOpen ? (
              <img
                className="preview-image-thumb"
                src={dataUrl}
                alt={attachment.name}
                onClick={() => setLightboxOpen(true)}
              />
            ) : null}
            {lightboxOpen ? (
              <div
                className="preview-lightbox"
                onClick={() => {
                  setLightboxOpen(false)
                  onClose?.()
                }}
              >
                <img className="preview-lightbox-image" src={dataUrl} alt={attachment.name} />
              </div>
            ) : null}
          </>
        ) : (
          <div className="preview-placeholder">Image preview unavailable</div>
        )}
      </div>
    )
  }

  if (attachment.mime === 'application/pdf') {
    return (
      <div className="preview-root">
        {dataUrl ? (
          <embed className="preview-pdf" src={dataUrl} type="application/pdf" />
        ) : (
          <div className="preview-file-chip">
            <span className="preview-file-icon">📄</span>
            <span className="preview-file-name">{attachment.name}</span>
            {sizeText ? <span className="preview-file-size">{sizeText}</span> : null}
          </div>
        )}
      </div>
    )
  }

  if (attachment.mime.startsWith('audio/')) {
    return (
      <div className="preview-root">
        {dataUrl ? (
          <audio className="preview-audio" controls src={dataUrl} />
        ) : (
          <div className="preview-file-chip">
            <span className="preview-file-icon">🔊</span>
            <span className="preview-file-name">{attachment.name}</span>
            {sizeText ? <span className="preview-file-size">{sizeText}</span> : null}
          </div>
        )}
      </div>
    )
  }

  if (attachment.mime.startsWith('video/')) {
    return (
      <div className="preview-root">
        {dataUrl ? (
          <video className="preview-video" controls src={dataUrl} />
        ) : (
          <div className="preview-file-chip">
            <span className="preview-file-icon">🎬</span>
            <span className="preview-file-name">{attachment.name}</span>
            {sizeText ? <span className="preview-file-size">{sizeText}</span> : null}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="preview-root">
      <div className="preview-file-chip">
        <span className="preview-file-icon">📎</span>
        <span className="preview-file-name">{attachment.name}</span>
        {sizeText ? <span className="preview-file-size">{sizeText}</span> : null}
      </div>
    </div>
  )
}
