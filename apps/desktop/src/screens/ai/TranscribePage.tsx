import React, { useEffect, useRef, useState } from 'react'
import { ScanText } from 'lucide-react'
import { ApiError, call } from '../../api'
import { Modal } from '../../components/Modal'
import { useToasts } from '../../hooks/useToasts'
import { aiReady, type AiInfo, type AiNoteTarget } from './ai-writing'
import { ChatGPTUsage } from './ChatGPTUsage'

type Props = AiNoteTarget & { pageNumber: number }

export function TranscribePage({ spaceId, noteId, pageNumber }: Props) {
  const [open, setOpen] = useState(false)
  const [info, setInfo] = useState<AiInfo>()
  const [response, setResponse] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const request = useRef('')
  const { add } = useToasts()

  // A page or note change unmounts the control and cancels the request.
  useEffect(() => {
    if (!open) return
    let active = true
    void call<AiInfo>('ai.info').then(
      (settings) => {
        if (active) setInfo(settings)
      },
      () => {
        if (active) setError('Could not check AI writing settings.')
      }
    )
    return () => {
      active = false
      if (request.current) void call('ai.cancel', { requestId: request.current }).catch(() => {})
      request.current = ''
    }
  }, [open])

  function close() {
    setOpen(false)
    setError('')
    setInfo(undefined)
    setResponse('')
    setPending(false)
  }

  const ready = info?.provider === 'chatgpt' && aiReady(info)
  async function send() {
    if (!info || !ready || request.current) return
    const requestId = crypto.randomUUID()
    request.current = requestId
    setPending(true)
    try {
      const text = await call<string>('ai.transcribe', {
        spaceId,
        noteId,
        pageNumber,
        requestId,
        model: info.model,
        account: info.chatgpt?.activeId,
        confirmed: true
      })
      if (request.current === requestId) setResponse(text)
    } catch (err) {
      if (request.current === requestId) setError(err instanceof ApiError ? err.message : 'Could not read this page.')
    } finally {
      if (request.current === requestId) {
        request.current = ''
        setPending(false)
      }
    }
  }

  return (
    <>
      <button
        className="button-ghost toolbar-button"
        aria-label="Transcribe page"
        title="Transcribe page with ChatGPT"
        onClick={() => setOpen(true)}
      >
        <ScanText size={16} />
      </button>
      {open && (
        <Modal
          title={'Transcribe page ' + pageNumber}
          onClose={close}
          actions={
            <>
              {ready && !response && !error && !pending && (
                <button className="button-primary" onClick={() => void send()}>
                  Send page to ChatGPT
                </button>
              )}
              {response && (
                <button
                  className="button-primary"
                  onClick={() =>
                    void navigator.clipboard.writeText(response).then(
                      () => add({ message: 'Transcription copied.' }),
                      () => add({ message: 'Could not copy the transcription.' })
                    )
                  }
                >
                  Copy text
                </button>
              )}
              <button className="button-secondary" onClick={close}>
                {pending ? 'Cancel' : 'Close'}
              </button>
            </>
          }
        >
          {error ? (
            <p className="error-text" role="alert">
              {error}
            </p>
          ) : !info ? (
            <p role="status">Checking AI writing settings…</p>
          ) : !ready ? (
            <p>Enable AI writing in Settings, sign in with ChatGPT and save a model that can read images.</p>
          ) : pending ? (
            <p role="status">Reading your page…</p>
          ) : response ? (
            <>
              <p>Check unclear words against the original. Your handwriting stays unchanged.</p>
              <div className="ai-writing-preview" style={{ whiteSpace: 'pre-wrap' }}>
                {response}
              </div>
            </>
          ) : (
            <p>
              Send an image of saved page {pageNumber} to OpenAI using {info.model}? This includes any writing by others
              on this page. Live pen movements stay out of the image. Private notes are blocked.
            </p>
          )}
          {ready && <ChatGPTUsage />}
        </Modal>
      )}
    </>
  )
}
