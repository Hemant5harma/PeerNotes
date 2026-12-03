// "Add a device": a QR and an 8-digit code for the new device.

import { toDataURL as qrToDataURL } from 'qrcode'
import { QR_DARK, QR_ECL, QR_LIGHT, QR_LOGO_DATA_URL } from '@peernotes/shared/qr-style'
import React, { useEffect, useRef, useState } from 'react'
import { call } from '../../api'
import { Modal } from '../../components/Modal'
import { useBackendEvent } from '../../hooks/useBackendEvent'
import { userMessage } from '../../labels'

type Link = { linkId: string; code: string; expires: number }

export function AddDeviceDialog({ onClose }: { onClose: () => void }) {
  const [link, setLink] = useState<Link | null>(null)
  const [qrUrl, setQrUrl] = useState<string | null>(null)
  const [state, setState] = useState<'creating' | 'active' | 'linked' | 'ended' | 'error'>('creating')
  const [error, setError] = useState('')
  const [now, setNow] = useState(Date.now())
  const liveRef = useRef<Link | null>(null)
  const createSeq = useRef(0)

  function cancelLive() {
    const l = liveRef.current
    liveRef.current = null
    if (l) call('link.cancel', { linkId: l.linkId }).catch(() => {})
  }

  function stopCreating() {
    createSeq.current++
    cancelLive()
  }

  async function create() {
    const seq = ++createSeq.current
    cancelLive()
    setLink(null)
    setState('creating')
    setError('')
    try {
      const res = await call<Link>('account.link.create', {})
      if (seq !== createSeq.current) {
        void call('link.cancel', { linkId: res.linkId }).catch(() => {})
        return
      }
      liveRef.current = res
      setLink(res)
      setNow(Date.now())
      setState('active')
    } catch (e) {
      if (seq !== createSeq.current) return
      setError(userMessage(e))
      setState('error')
    }
  }

  useEffect(() => {
    void create()
    return stopCreating
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!link) {
      setQrUrl(null)
      return
    }
    let cancelled = false
    qrToDataURL(`peernotes://link?c=${link.code.replace(/\D/g, '')}`, {
      errorCorrectionLevel: QR_ECL,
      margin: 1,
      width: 560,
      color: { dark: QR_DARK, light: QR_LIGHT }
    })
      .then((u) => {
        if (!cancelled) setQrUrl(u)
      })
      .catch(() => {
        if (!cancelled) setQrUrl(null)
      })
    return () => {
      cancelled = true
    }
  }, [link])

  useEffect(() => {
    if (state !== 'active') return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [state])

  useBackendEvent('link.ended', (data) => {
    const d = data as { linkId?: string; reason?: string }
    if (!link || d.linkId !== link.linkId) return
    liveRef.current = null
    setState(d.reason === 'used' ? 'linked' : 'ended')
  })

  const remaining = link ? Math.max(0, Math.floor((link.expires - now) / 1000)) : 0
  const expired = state === 'ended' || (state === 'active' && remaining <= 0)
  const code = link ? (link.code.length === 8 ? `${link.code.slice(0, 4)} ${link.code.slice(4)}` : link.code) : ''

  return (
    <Modal
      title="Add a device"
      onClose={onClose}
      actions={
        <button className="button-secondary" onClick={onClose}>
          Close
        </button>
      }
    >
      <p>Only add your own devices here. Never add another person's device — share a space with them instead.</p>
      {error ? (
        <div className="error-text" role="alert">
          {error}
        </div>
      ) : null}
      {state === 'error' ? (
        <button className="button-primary" onClick={() => void create()}>
          Retry
        </button>
      ) : state === 'linked' ? (
        <div className="link-success">Device added</div>
      ) : expired ? (
        <div className="link-status-box">
          <p>This code is no longer active.</p>
          <button className="button-primary" onClick={() => void create()}>
            New code
          </button>
        </div>
      ) : !link ? (
        <div className="progress-row">
          <div className="spinner" />
          <span>Creating a code…</span>
        </div>
      ) : (
        <>
          <p>On your new device choose “I already use PeerNotes”, then scan this QR or type the code.</p>
          <div className="link-qr-box">
            {qrUrl ? (
              <div className="link-qr-frame">
                <img
                  className="link-qr"
                  src={qrUrl}
                  alt="QR code to scan on your new device"
                  width={240}
                  height={240}
                />
                <img
                  className="link-qr-logo"
                  src={QR_LOGO_DATA_URL}
                  alt=""
                  aria-hidden="true"
                  style={{ background: QR_LIGHT }}
                />
              </div>
            ) : (
              <div className="link-qr link-qr-placeholder">Generating QR…</div>
            )}
          </div>
          <div className="link-code-row">
            <span className="link-code">{code}</span>
          </div>
          <div className="muted link-countdown">
            Expires in {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}. It works once.
          </div>
          <p className="muted">Keep PeerNotes open here until the other device has joined.</p>
        </>
      )}
    </Modal>
  )
}
