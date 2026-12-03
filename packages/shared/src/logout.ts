// "Log out of this device": what the dialog
// shows for each account.logout result. Shared by desktop and Android; no React.

export type LogoutResult = {
  erased: boolean
  lastDevice?: boolean
  phraseSaved?: boolean
  removalDelivered?: boolean
  reason?: string
}

export type LogoutStep =
  | { kind: 'confirm' }
  | { kind: 'working' }
  | { kind: 'lastDevice'; phraseSaved: boolean }
  | { kind: 'notDelivered' }
  | { kind: 'done' }

/** The word the person types to erase the account's only device. */
export const ERASE_WORD = 'erase'

/** Next dialog step after an account.logout call returns. */
export function stepAfter(result: LogoutResult): LogoutStep {
  if (result.erased) return { kind: 'done' }
  if (result.lastDevice) return { kind: 'lastDevice', phraseSaved: !!result.phraseSaved }
  return { kind: 'notDelivered' }
}

/** Parameters for the call made from each step's main button. */
export function logoutParams(step: LogoutStep, typed = ''): { force?: boolean; confirm?: string } {
  if (step.kind === 'lastDevice') return typed.trim().toLowerCase() === ERASE_WORD ? { confirm: ERASE_WORD } : {}
  if (step.kind === 'notDelivered') return { force: true }
  return {}
}

/** The last-device erase button stays disabled until the word is typed. */
export function canErase(step: LogoutStep, typed: string): boolean {
  return step.kind !== 'lastDevice' || typed.trim().toLowerCase() === ERASE_WORD
}

/** Parameters for Stop syncing with another device. */
export function stopSyncingParams(deviceId: string, erase: boolean): { deviceId: string; erase: boolean } {
  return { deviceId, erase }
}
