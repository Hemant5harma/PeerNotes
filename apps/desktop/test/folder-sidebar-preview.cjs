// Local browser preview of the production renderer with disposable IPC fixtures.
// Run after build:renderer. Open /?ai to turn on fake AI replies. No backend or user data.
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const Y = require('yjs')
const dist = path.resolve(__dirname, '../dist')
const names = ['Project outline', 'Meeting notes', 'Next steps', 'Research ideas', 'Garden club notes']
const gardenBody =
  '---\nproject: Garden\n---\nThe garden club met on Monday. We needs to buy seeds.\n\n- [ ] Ask Lee about tools'
const note = (noteId, name, index) => ({
  noteId,
  folderId: 'a',
  name,
  excerpt: 'A sample note for the desktop preview.',
  order: String(index).padStart(2, '0'),
  deleted: false,
  updatedAt: Date.now() - index * 3600e3,
  seq: 0
})
const sampleNotes = names.map((name, i) => note('sample' + i, name, i))
const manyNotes = Array.from({ length: 30 }, (_, i) => note('n' + i, 'Meeting notes ' + (i + 1), i + names.length))
const records = new Map([...sampleNotes, ...manyNotes].map((note) => [note.noteId, note]))
const docs = new Map()
const b64 = (bytes) => Buffer.from(bytes).toString('base64')
function sampleDoc(note, spaceId) {
  const id = spaceId + ':' + note.noteId
  let doc = docs.get(id)
  if (!doc) {
    doc = new Y.Doc()
    const body =
      note.name === 'Garden club notes'
        ? gardenBody
        : '# ' + note.name + '\n\nA sample note for the desktop preview.\n\n- Review the plan\n- Add next steps'
    doc.getText('md').insert(0, body)
    docs.set(id, doc)
  }
  return doc
}

const fixture = `
const personal = { spaceId: 'personal', name: 'Personal', kind: 'personal', person: 'me', writable: true, role: 'admin' }
const team = { ...personal, spaceId: 'team', name: 'Team notes', kind: 'shared', person: 'other', role: 'editor' }
const viewer = { ...team, spaceId: 'viewer', name: 'Reference library', writable: true, role: 'viewer' }
let folders = [
  { folderId: 'a', parentId: null, name: 'Projects', order: 'a0' },
  { folderId: 'b', parentId: 'a', name: 'Planning', order: 'a1' },
  { folderId: 'c', parentId: 'b', name: 'Research', order: 'a2' },
  { folderId: 'd', parentId: null, name: 'Journal', order: 'b0' }
]
// Open with ?many to add 22 spaces, 36 folders, and 30 notes.
const many = location.search.includes('many')
const moreSpaces = many ? Array.from({ length: 22 }, (_, i) => ({ ...team, spaceId: 'extra' + i, name: 'Client workspace ' + (i + 1) + (i % 4 === 0 ? ' with a long name' : ''), role: ['editor', 'viewer', 'admin'][i % 3] })) : []
if (many) for (let i = 0; i < 36; i++) folders.push({ folderId: 'm' + i, parentId: i % 5 === 0 ? null : 'm' + (i - (i % 5)), name: 'Folder ' + (i + 1), order: 'c' + String(i).padStart(2, '0') })
const notes = ${JSON.stringify(sampleNotes)}.concat(many ? ${JSON.stringify(manyNotes)} : [])
const models = ['preview-model', 'preview-small']
let ai = { enabled: new URLSearchParams(location.search).has('ai'), provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: models[0], hasKey: true, secureStorage: true, keyTemporary: false }
const writingRequests = new Map()
const listeners = new Set()
let saved = []
window.peernotes = {
  prefs: {},
  onEvent: (cb) => { listeners.add(cb); return () => listeners.delete(cb) },
  invoke: async (method, params = {}) => {
    if (method === 'ai.info') return { ok: true, result: { ...ai } }
    if (method === 'ai.save') {
      const { key, ...config } = params
      ai = { ...ai, ...config, ...(key === undefined ? {} : { hasKey: !!key }) }
      return { ok: true, result: { ...ai } }
    }
    if (method === 'ai.models') return { ok: true, result: models }
    if (method === 'ai.test') return { ok: true, result: { models } }
    if (method === 'ai.cancel') {
      writingRequests.get(params.requestId)?.()
      return { ok: true, result: {} }
    }
    if (method === 'ai.run') {
      const replies = {
        tidy: '## Garden club meeting\\n\\nThe garden club met on Monday. We need to buy seeds.\\n\\n- [ ] Ask Lee about tools',
        summary: 'The garden club met on Monday and plans to buy seeds and check with Lee about tools.',
        tasks: '- [ ] Buy seeds\\n- [ ] Ask Lee about tools',
        title: 'Garden club meeting',
        folder: params.folders?.[0]?.id || 'none',
        grammar: params.text.replace('We needs', 'We need'),
        shorten: 'Buy seeds and ask Lee about tools.',
        expand: 'The club needs to buy seeds and find out which tools Lee can bring.',
        translate: 'El club de jardinería se reunió el lunes.'
      }
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          writingRequests.delete(params.requestId)
          resolve({ ok: true, result: replies[params.action] })
        }, 500)
        writingRequests.set(params.requestId, () => {
          clearTimeout(timer)
          writingRequests.delete(params.requestId)
          resolve({ ok: false, error: { code: 'CANCELLED', message: 'Request cancelled.' } })
        })
      })
    }
    if (method === 'notes.rename' || method === 'notes.move') {
      const note = notes.find((n) => n.noteId === params.noteId)
      if (method === 'notes.rename') note.name = params.name
      else note.folderId = params.folderId
    }
    if (method === 'notes.saveVersion') return { ok: true, result: { versionId: 'before-writing' } }
    if (method === 'folders.create') {
      if (folders.some((f) => f.parentId === params.parentId && f.name.toLowerCase() === params.name.toLowerCase())) return { ok: false, error: { code: 'NAME_TAKEN', message: 'Duplicate' } }
      const folderId = String(Date.now())
      folders.push({ folderId, parentId: params.parentId, name: params.name, order: 'z' })
      return { ok: true, result: { folderId } }
    }
    if (method === 'folders.update') {
      if (params.name && folders.some((f) => f.folderId !== params.folderId && f.parentId === folders.find((f) => f.folderId === params.folderId)?.parentId && f.name.toLowerCase() === params.name.toLowerCase())) return { ok: false, error: { code: 'NAME_TAKEN', message: 'Duplicate' } }
      folders = folders.map((f) => f.folderId === params.folderId ? { ...f, ...params } : f)
    }
    if (method === 'folders.delete') {
      saved = folders
      const under = (id) => id === params.folderId || (folders.find((f) => f.folderId === id)?.parentId && under(folders.find((f) => f.folderId === id).parentId))
      folders = folders.filter((f) => !under(f.folderId))
    }
    if (method === 'folders.restore') folders = saved
    if (['notes.get', 'notes.update', 'notes.diff', 'notes.rename', 'notes.move'].includes(method)) {
      const reply = await fetch('/note', { method: 'POST', body: JSON.stringify({ method, params }) })
      return reply.json()
    }
    const results = {
      'spaces.list': [personal, team, viewer, ...moreSpaces], 'folders.list': structuredClone(folders), 'notes.list': notes.filter((n) => !params.folderId || n.folderId === params.folderId),
      'members.list': { persons: [
        { personId: 'me', isMe: true, role: params.spaceId === 'viewer' ? 'viewer' : 'editor', status: 'active' },
        { personId: 'other', role: 'admin', status: 'active', owner: true },
        { personId: 'third', role: 'editor', status: 'active' }
      ], devices: [] },
      'account.status': { personId: 'me', displayName: 'Test owner', phraseSaved: true, account: { state: 'ready' }, devices: [] },
      'notes.backlinks': [], 'notes.historySummary': { recent: [], oldestCreatedAt: null }, 'sync.status': [], 'attachments.list': [], 'attachments.metadata': [], 'app.getSettings': { startAtLogin: false }, 'link.pending': [], 'invites.list': []
    }
    return { ok: true, result: results[method] ?? {} }
  }
}
`
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.html': 'text/html' }
http
  .createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/note') {
      res.setHeader('Content-Type', 'application/json')
      try {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const { method, params } = JSON.parse(Buffer.concat(chunks).toString())
        const note = records.get(params.noteId)
        if (!note) {
          res.end(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'Note unavailable' } }))
          return
        }
        const doc = sampleDoc(note, params.spaceId)
        if (method === 'notes.rename') note.name = params.name
        if (method === 'notes.move') note.folderId = params.folderId
        if (method === 'notes.update') Y.applyUpdate(doc, Buffer.from(params.update, 'base64'))
        const result =
          method === 'notes.diff'
            ? { update: b64(Y.encodeStateAsUpdate(doc, Buffer.from(params.stateVector, 'base64'))) }
            : { ...note, body: doc.getText('md').toString(), ydoc: b64(Y.encodeStateAsUpdate(doc)) }
        res.end(JSON.stringify({ ok: true, result }))
      } catch {
        res.end(JSON.stringify({ ok: false, error: { code: 'INTERNAL', message: 'Note unavailable' } }))
      }
      return
    }
    if (req.url === '/fixture.js') {
      res.setHeader('Content-Type', 'text/javascript')
      res.end(fixture)
      return
    }
    const requested = new URL(req.url, 'http://localhost').pathname
    const file = path.resolve(dist, '.' + (requested === '/' ? '/index.html' : requested))
    if (!file.startsWith(dist + path.sep)) {
      res.writeHead(403)
      res.end()
      return
    }
    try {
      let content = fs.readFileSync(file)
      if (requested === '/') {
        // The preview's fake note calls use the same loopback server as the page.
        content = content
          .toString()
          .replace("connect-src 'none'", "connect-src 'self'")
          .replace('<title>', '<script src="/fixture.js"></script><title>')
      }
      res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream')
      res.end(content)
    } catch {
      res.writeHead(404)
      res.end()
    }
  })
  .listen(4318, '127.0.0.1', () => console.log('Folder sidebar preview: http://127.0.0.1:4318'))
