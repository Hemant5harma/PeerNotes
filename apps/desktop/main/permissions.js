const path = require('node:path')
const { pathToFileURL } = require('node:url')

const readerUrl = pathToFileURL(path.join(__dirname, '../dist/index.html')).href

// Only Chromium's user-activated fullscreen request from our main document.
// Quick capture, subframes and automatic-fullscreen keep the default denial.
function allowPermission(mainWindow, contents, permission, details) {
  if (permission === 'clipboard-sanitized-write') return true
  return (
    permission === 'fullscreen' &&
    !!mainWindow &&
    !mainWindow.isDestroyed() &&
    contents === mainWindow.webContents &&
    details.isMainFrame === true &&
    details.requestingUrl === readerUrl
  )
}

module.exports = { allowPermission }
