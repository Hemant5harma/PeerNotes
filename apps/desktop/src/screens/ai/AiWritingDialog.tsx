import React, { useEffect, useMemo, useRef, useState } from 'react'
import { aiActions } from '@peernotes/shared/ai'
import { renderMarkdown } from '@peernotes/editor'
import { Modal } from '../../components/Modal'
import { useToasts } from '../../hooks/useToasts'
import { diffLines } from '../HistoryDialog'
import { taskList } from './ai-writing'
import { ChatGPTUsage } from './ChatGPTUsage'
import type { useAiWriting } from './useAiWriting'

type Writing = ReturnType<typeof useAiWriting>

const missingLabels = {
  attachment: ['attachment', 'attachments'],
  image: ['image', 'images'],
  wikilink: ['note link', 'note links'],
  link: ['link', 'links'],
  code: ['code block', 'code blocks'],
  checkbox: ['checkbox', 'checkboxes']
}

export function AiWritingDialog({ writing, canWrite }: { writing: Writing; canWrite: boolean }) {
  const { add } = useToasts()
  const [changes, setChanges] = useState(false)
  const [language, setLanguage] = useState(writing.language)
  const languageInput = useRef<HTMLInputElement>(null)
  const dialog = writing.dialog
  const view = dialog?.view
  const action = dialog?.session.action
  const source = dialog?.session.input.text ?? ''
  const result = view?.phase === 'result' ? view.result : null
  const text =
    action === 'folder' && view?.phase === 'result'
      ? (view.folderName ?? '')
      : action === 'tasks'
        ? taskList(result?.text ?? '')
        : (result?.text ?? '')

  const html = useMemo(() => {
    if (!text || action === 'title' || action === 'folder') return ''
    const preview = document.createElement('template')
    preview.innerHTML = renderMarkdown(text, { mermaid: false, webImages: false, attachmentImagesOnly: true }).html
    // The suggestion is a static preview. Links and code controls belong to the note.
    preview.content.querySelectorAll('a[href]').forEach((link) => link.removeAttribute('href'))
    preview.content.querySelectorAll('button').forEach((button) => button.remove())
    return preview.innerHTML
  }, [action, text])

  const diff = useMemo(() => {
    if (!changes || !text) return null
    const before = source.split('\n')
    const after = text.split('\n')
    return (before.length + 1) * (after.length + 1) <= 1_000_000 ? diffLines(source, text) : null
  }, [changes, source, text])

  useEffect(() => {
    if (view?.phase === 'language') languageInput.current?.focus()
  }, [view?.phase])

  if (!dialog || !view || !action) return null

  const canApply = canWrite && !!text
  const applying = view.phase === 'result' && view.applying
  const dismiss = () => {
    if (!applying) writing.close()
  }
  const cancel = (
    <button className="button-secondary" onClick={dismiss} disabled={applying}>
      Cancel
    </button>
  )

  function translate(event: React.FormEvent) {
    event.preventDefault()
    if (language.trim()) writing.translate(language.trim())
  }

  const warnings = Object.entries(missingLabels).flatMap(([kind, [single, plural]]) => {
    const count = result?.missing.filter((item) => item.kind === kind).length ?? 0
    if (!count) return []
    return [count === 1 ? `1 ${single} from your note is missing.` : `${count} ${plural} from your note are missing.`]
  })
  if (result?.newLinks.length) warnings.push('The suggestion contains new links. Check them before applying.')

  const actions = (
    <>
      {view.phase === 'consent' ? (
        <button className="button-primary" onClick={writing.accept}>
          Continue
        </button>
      ) : null}
      {view.phase === 'language' ? (
        <button className="button-primary" type="submit" form="ai-translation-language" disabled={!language.trim()}>
          Translate
        </button>
      ) : null}
      {view.phase === 'result' ? (
        <>
          {canApply ? (
            <button
              className="button-primary"
              disabled={applying}
              onClick={() => void writing.apply(dialog.session, view)}
            >
              Apply
            </button>
          ) : null}
          {text ? (
            <button
              className="button-secondary"
              disabled={applying}
              onClick={() => {
                void navigator.clipboard.writeText(text).then(
                  () => add({ message: 'Copied.' }),
                  () => add({ message: 'Could not copy the suggestion.' })
                )
              }}
            >
              Copy
            </button>
          ) : null}
        </>
      ) : null}
      {view.phase === 'result' || view.phase === 'error' ? (
        <button
          className="button-secondary"
          disabled={applying}
          onClick={() => {
            setChanges(false)
            writing.retry()
          }}
        >
          Try again
        </button>
      ) : null}
      {cancel}
    </>
  )

  return (
    <Modal title={aiActions[action].label} wide onClose={dismiss} actions={actions}>
      {dialog.session.info.provider === 'chatgpt' && <ChatGPTUsage />}
      <div role="status">{view.phase === 'waiting' ? 'Working…' : applying ? 'Applying…' : ''}</div>
      {view.phase === 'consent' ? (
        <p>Notes from this space will be sent to {writing.providerName}. Other people wrote some of this.</p>
      ) : null}
      {view.phase === 'language' ? (
        <form id="ai-translation-language" className="form-row" onSubmit={translate}>
          <label htmlFor="ai-translation-target">Language</label>
          <input
            id="ai-translation-target"
            className="text-input"
            ref={languageInput}
            maxLength={100}
            value={language}
            onChange={(event) => setLanguage(event.target.value)}
          />
        </form>
      ) : null}
      {view.phase === 'error' ? (
        <p className="error-text" role="alert">
          {view.message}
        </p>
      ) : null}
      {view.phase === 'result' ? (
        <>
          {(action === 'tidy' || action === 'grammar') && text ? (
            <div className="ai-writing-buttons" role="group" aria-label="Result view">
              <button className="button-secondary" aria-pressed={!changes} onClick={() => setChanges(false)}>
                Preview
              </button>
              <button className="button-secondary" aria-pressed={changes} onClick={() => setChanges(true)}>
                Changes
              </button>
            </div>
          ) : null}
          {changes && text ? (
            diff ? (
              <div
                className="history-diff ai-writing-preview"
                tabIndex={0}
                role="region"
                aria-label="Changes from before to after"
              >
                {diff.map(({ type, text: line }, index) => (
                  <div key={index} className={`history-diff-line history-diff-${type}`}>
                    <span aria-hidden="true" className="history-diff-sign">
                      {type === 'add' ? '+' : type === 'del' ? '−' : ' '}
                    </span>
                    {type !== 'same' ? (
                      <span className="history-sr">{type === 'add' ? 'Added: ' : 'Removed: '}</span>
                    ) : null}
                    {line || ' '}
                  </div>
                ))}
              </div>
            ) : (
              <>
                <h3>Before</h3>
                <pre className="history-diff ai-writing-preview" tabIndex={0}>
                  {source}
                </pre>
                <h3>After</h3>
                <pre className="history-diff ai-writing-preview" tabIndex={0}>
                  {text}
                </pre>
              </>
            )
          ) : html ? (
            <div className="peernotes-reading ai-writing-preview" dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            <p className="ai-writing-preview">
              {text || (action === 'tasks' ? 'No tasks found.' : 'No folder fits this note.')}
            </p>
          )}
          {!canWrite ? <p>This note is read-only. You can copy the suggestion.</p> : null}
          {warnings.length ? (
            <ul className="ai-writing-warnings">
              {warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : null}
          {view.message ? (
            <p className="error-text" role="alert">
              {view.message}
            </p>
          ) : null}
        </>
      ) : null}
    </Modal>
  )
}
