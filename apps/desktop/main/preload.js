const { contextBridge, ipcRenderer, webFrame } = require('electron')

// Saved settings, read synchronously so main.tsx can apply the theme before
// the first paint (no flash of the wrong theme).
let prefs = {}
try {
  const res = ipcRenderer.sendSync('peernotes:prefs-sync')
  if (res && typeof res === 'object') prefs = res
} catch {
  // The renderer can start with its default preferences.
}

contextBridge.exposeInMainWorld('peernotes', {
  invoke: (method, params) => ipcRenderer.invoke('peernotes:invoke', { method, params: params || {} }),
  onEvent: (cb) => {
    const handler = (_e, msg) => cb(msg)
    ipcRenderer.on('peernotes:event', handler)
    return () => ipcRenderer.removeListener('peernotes:event', handler)
  },
  prefs,
  setZoomFactor: (factor) => {
    if (typeof factor === 'number' && factor >= 0.5 && factor <= 3) webFrame.setZoomFactor(factor)
  }
})
