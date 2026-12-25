const crypto = require('node:crypto')

const CLIENTS = ['ChatGPT', 'Claude', 'Codex']
const validSpace = (id) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)
const validItem = (id) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)
const validLevel = (level) => ['read', 'write', 'off'].includes(level)

function cleanClients(raw) {
  const clients = {}
  for (const name of CLIENTS) {
    const config = raw?.[name]
    if (typeof config?.key !== 'string' || !config.key || config.key.length > 4096) continue
    const spaces = {}
    const folders = {}
    for (const [id, level] of Object.entries(config.spaces || {}))
      if (validSpace(id) && validLevel(level)) spaces[id] = level
    for (const [space, values] of Object.entries(config.folders || {})) {
      if (!validSpace(space)) continue
      for (const [id, level] of Object.entries(values || {})) {
        if (!validItem(id)) continue
        folders[space] ??= {}
        folders[space][id] = validLevel(level) ? level : 'off'
      }
    }
    const dest = config.destination
    const destination =
      validSpace(dest?.spaceId) && validItem(dest.folderId)
        ? { spaceId: dest.spaceId, folderId: dest.folderId }
        : undefined
    clients[name] = { key: config.key, spaces, folders, destination }
    if (name === 'Codex') clients[name].allowHandwriting = config.allowHandwriting === true
  }
  return clients
}

// Never persist a plaintext secret, or put it in renderer state. A machine
// without a keystore can connect until PeerNotes quits.
function createClients(settings, safeStorage) {
  const tokens = new Map()
  const seen = new Map()
  function secure() {
    try {
      return (
        safeStorage.isEncryptionAvailable() &&
        (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
      )
    } catch {
      return false
    }
  }
  const clients = settings.mcpClients
  for (const name of CLIENTS) {
    if (!clients[name]) continue
    try {
      if (secure()) {
        const token = safeStorage.decryptString(Buffer.from(clients[name].key, 'base64'))
        if (/^[a-f0-9]{64}$/.test(token)) tokens.set(name, token)
      }
    } catch {
      /* New OS account or keystore. Require a fresh pairing. */
    }
    if (!tokens.has(name)) delete clients[name]
  }
  function configure({ client, action, spaceId, folderId, level, enabled }) {
    if (!CLIENTS.includes(client)) return false
    if (action === 'disconnect') {
      tokens.delete(client)
      seen.delete(client)
      delete clients[client]
      return true
    }
    if (action === 'connect' && !tokens.has(client)) {
      const token = crypto.randomBytes(32).toString('hex')
      const key = secure() ? safeStorage.encryptString(token).toString('base64') : ''
      clients[client] = { key, spaces: {}, folders: {} }
      tokens.set(client, token)
      return true
    }
    if (!tokens.has(client)) return false
    const previous = clients[client]
    if (action === 'handwriting') {
      if (client !== 'Codex' || typeof enabled !== 'boolean') return false
      clients[client] = { ...previous, allowHandwriting: enabled }
      return true
    }
    if (action === 'destination') {
      if (folderId !== null && !(validSpace(spaceId) && validItem(folderId))) return false
      clients[client] = { ...previous, destination: folderId === null ? undefined : { spaceId, folderId } }
      return true
    }
    if (action !== 'grant' || !validSpace(spaceId)) return false
    if (folderId === undefined && validLevel(level)) {
      clients[client] = { ...previous, spaces: { ...previous.spaces, [spaceId]: level } }
    } else if (validItem(folderId) && (validLevel(level) || level === 'inherit')) {
      const rules = { ...previous.folders[spaceId] }
      if (level === 'inherit') delete rules[folderId]
      else rules[folderId] = level
      clients[client] = { ...previous, folders: { ...previous.folders, [spaceId]: rules } }
    } else return false
    return true
  }
  function grants(client) {
    const { spaces, folders, destination, allowHandwriting } = clients[client]
    return {
      spaces,
      folders,
      destination,
      ...(client === 'Codex' && { allowHandwriting: allowHandwriting === true })
    }
  }
  function connections() {
    return [...tokens].map(([client, token]) => ({
      token,
      permissions: {
        client,
        ...grants(client),
        askBeforeEachWrite: true,
        customizeAppearance: false,
        manageTemplatesSmartFolders: false
      }
    }))
  }
  function info() {
    return Object.fromEntries(
      [...tokens.keys()].map((client) => {
        return [client, { ...grants(client), temporary: !clients[client].key, seen: seen.get(client) }]
      })
    )
  }
  return {
    configure,
    connections,
    info,
    token: (name) => tokens.get(name),
    connected: (name) => seen.set(name, Date.now()),
    reset() {
      for (const client of CLIENTS) configure({ client, action: 'disconnect' })
    }
  }
}
module.exports = { CLIENTS, createClients, cleanClients }
