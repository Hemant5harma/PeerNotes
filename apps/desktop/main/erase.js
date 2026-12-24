// Desktop side of "Log out of this device" and remote erase. The engine has already deleted its own
// data directory; these are the account-tied bits the main process keeps.

// Settings that belong to the account include AI writing and AI access. App
// preferences (start at login, background sync, theme and other prefs) stay.
function settingsAfterErase(settings) {
  const next = { ...settings, aiAccess: false, mcpSpaces: {}, mcpToken: '', mcpClients: {} }
  delete next.aiWriting
  return next
}

module.exports = { settingsAfterErase }
