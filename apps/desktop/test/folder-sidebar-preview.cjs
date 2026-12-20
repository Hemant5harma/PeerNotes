// Local browser preview of the production renderer with disposable IPC fixtures.
// Run after build:renderer, then open the printed URL. No backend or user data.
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const dist = path.resolve(__dirname, '../dist')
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
// Open with ?many to check long lists: 25 spaces, 40 folders, 30 notes.
const many = location.search.includes('many')
const moreSpaces = many ? Array.from({ length: 22 }, (_, i) => ({ ...team, spaceId: 'extra' + i, name: 'Client workspace ' + (i + 1) + (i % 4 === 0 ? ' with a long name' : ''), role: ['editor', 'viewer', 'admin'][i % 3] })) : []
if (many) for (let i = 0; i < 36; i++) folders.push({ folderId: 'm' + i, parentId: i % 5 === 0 ? null : 'm' + (i - (i % 5)), name: 'Folder ' + (i + 1), order: 'c' + String(i).padStart(2, '0') })
const manyNotes = many ? Array.from({ length: 30 }, (_, i) => ({ noteId: 'n' + i, folderId: 'a', name: 'Meeting notes ' + (i + 1), excerpt: '', order: 'a' + i, deleted: false, updatedAt: Date.now() - i * 3600e3, seq: 0 })) : []
const listeners = new Set()
let saved = []
window.peernotes = {
  prefs: {},
  onEvent: (cb) => { listeners.add(cb); return () => listeners.delete(cb) },
  invoke: async (method, params = {}) => {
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
    const results = {
      'spaces.list': [personal, team, viewer, ...moreSpaces], 'folders.list': structuredClone(folders), 'notes.list': manyNotes,
      'members.list': { persons: [
        { personId: 'me', isMe: true, role: params.spaceId === 'viewer' ? 'viewer' : 'editor', status: 'active' },
        { personId: 'other', role: 'admin', status: 'active', owner: true },
        { personId: 'third', role: 'editor', status: 'active' }
      ], devices: [] },
      'account.status': { personId: 'me', displayName: 'Test owner', phraseSaved: true, account: { state: 'ready' }, devices: [] },
      'app.getSettings': { startAtLogin: false }, 'link.pending': [], 'invites.list': []
    }
    return { ok: true, result: results[method] ?? {} }
  }
}
`
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.html': 'text/html' }
http
  .createServer((req, res) => {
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
      if (requested === '/')
        content = content.toString().replace('<title>', '<script src="/fixture.js"></script><title>')
      res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream')
      res.end(content)
    } catch {
      res.writeHead(404)
      res.end()
    }
  })
  .listen(4318, '127.0.0.1', () => console.log('Folder sidebar preview: http://127.0.0.1:4318'))
