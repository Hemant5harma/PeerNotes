import {
  aiActions,
  aiProviders,
  checkBaseUrl,
  splitAiFrontMatter,
  type AiAction,
  type AiProvider,
  type ChatGPTStatus
} from '@peernotes/shared/ai'
import type { AiEdit, EditorSelection } from '@peernotes/editor'

export type AiInfo = {
  enabled: boolean
  provider: AiProvider
  model: string
  baseUrl: string
  hasKey: boolean
  keyTemporary: boolean
  secureStorage: boolean
  chatgpt?: ChatGPTStatus
}

export const AI_WRITING_SECTION = 'AI writing'

export function writingActions(hasSelection: boolean): AiAction[] {
  return (Object.keys(aiActions) as AiAction[]).filter((action) => {
    const scope = aiActions[action].scope
    return scope === 'both' || scope === (hasSelection ? 'selection' : 'note')
  })
}

export function aiReady(info: AiInfo): boolean {
  if (info.provider === 'chatgpt') return info.enabled && !!info.model && !!info.chatgpt?.signedIn
  return info.enabled && !!info.model && !!info.baseUrl && (!aiProviders[info.provider].keyRequired || info.hasKey)
}

export function writingDisclosure(provider: AiProvider, address: string): string {
  if (provider === 'chatgpt')
    return 'OpenAI receives the text or page you choose. Eligible requests use your ChatGPT plan or credits.'
  try {
    const url = new URL(checkBaseUrl(address, { allowLocalHttp: true }))
    checkBaseUrl('http://' + url.host, { allowLocalHttp: true })
    const loopback =
      url.hostname === '[::1]' || url.hostname.startsWith('127.') || /(?:^|\.)localhost\.?$/.test(url.hostname)
    return loopback
      ? 'The text you choose stays on this computer.'
      : 'The text you choose is sent to the address on your network.'
  } catch {
    return (
      'The text you choose is sent to ' +
      aiProviders[provider].label +
      '. PeerNotes has no server for this. Your provider may charge you.'
    )
  }
}

export function writingInput(body: string, selection: EditorSelection, action: AiAction) {
  const start = splitAiFrontMatter(body).frontMatter.length
  const useSelection = selection.from !== selection.to && aiActions[action].scope !== 'note'
  const from = useSelection ? Math.max(selection.from, start) : start
  const to = useSelection ? Math.max(selection.to, from) : body.length
  return { from, to, text: body.slice(from, to) }
}

export function taskList(result: string): string {
  return result
    .split(/\r?\n/)
    .filter((line) => /^[ \t]*[-+*][ \t]+\[[ xX]\][ \t]+\S/.test(line))
    .join('\n')
}

export function writingEdit(
  body: string,
  range: { from: number; to: number },
  action: AiAction,
  result: string
): AiEdit {
  const { frontMatter } = splitAiFrontMatter(body)
  const newline = body.includes('\r\n') ? '\r\n' : '\n'
  const section = (heading: string) => '## ' + heading + newline + newline + result.trim()
  let insert: string
  if (action === 'summary') {
    const padding = frontMatter && !frontMatter.endsWith('\n') ? newline : ''
    insert = frontMatter + padding + section('Summary') + newline + newline + body.slice(frontMatter.length)
  } else if (action === 'tasks') {
    const padding =
      body.endsWith('\n\n') || body.endsWith('\r\n\r\n') ? '' : body.endsWith('\n') ? newline : newline + newline
    insert = body + padding + section('Tasks') + newline
  } else {
    insert = body.slice(0, range.from) + result + body.slice(range.to)
  }
  // Guard the entire snapshot, including changes outside a selection or a new section.
  return { from: 0, to: body.length, expected: body, insert }
}

export type AiNoteTarget = { spaceId: string; noteId: string }

export function sameAiNote(left: AiNoteTarget | null, right: AiNoteTarget | null): boolean {
  return !!left && !!right && left.spaceId === right.spaceId && left.noteId === right.noteId
}

type Destination = Pick<AiInfo, 'provider' | 'baseUrl' | 'chatgpt'>

// A custom provider can point somewhere else later, so the address is part of the consent.
function writingConsentKey(spaceId: string, { provider, baseUrl, chatgpt }: Destination): string {
  const account = provider === 'chatgpt' ? [chatgpt?.activeId] : []
  return 'peernotes.ai-writing.consent.' + JSON.stringify([spaceId, provider, baseUrl, ...account])
}

export function createWritingConsent(read: (key: string) => string, write: (key: string, value: string) => void) {
  const remembered = new Set<string>()
  return {
    has(spaceId: string, destination: Destination) {
      const key = writingConsentKey(spaceId, destination)
      return remembered.has(key) || read(key) === '1'
    },
    remember(spaceId: string, destination: Destination) {
      const key = writingConsentKey(spaceId, destination)
      remembered.add(key)
      write(key, '1')
    }
  }
}

export function writingSnapshotMatches(
  before: { body: string; name: string; folderId: string; changed: boolean },
  current: { body: string | undefined; name: string | undefined; folderId: string | undefined }
): boolean {
  return (
    !before.changed &&
    before.body === current.body &&
    before.name === current.name &&
    before.folderId === current.folderId
  )
}
