// Desktop side of "Log out of this device" and remote erase. The engine has already deleted its own
// data directory; these are the account-tied bits the main process keeps.

// Settings that belong to the account: AI access per space and its token. App
// preferences (start at login, background sync, theme and other prefs) stay.
function settingsAfterErase(settings) {
  return { ...settings, aiAccess: false, mcpSpaces: {}, mcpToken: '' }
}

module.exports = { settingsAfterErase }
