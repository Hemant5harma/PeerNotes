// Recovery file rules shared by the desktop and mobile screens. The engine checks the length again.

export const RECOVERY_MIN_PASSWORD = 10
export const RECOVERY_FILE_EXT = 'peernotes-recovery'

/** Why the Create button is disabled, or null when the passwords are fine. */
export function recoveryPasswordProblem(password: string, confirm: string): string | null {
  const length = [...password.normalize('NFKC')].length
  if (length === 0) return 'Choose a password.'
  if (length < RECOVERY_MIN_PASSWORD) return `Use at least ${RECOVERY_MIN_PASSWORD} characters (${length} so far).`
  if (confirm.length === 0) return 'Type the password again.'
  if (password !== confirm) return "The two passwords don't match."
  return null
}

/** e.g. "PeerNotes recovery 2026-11-30.peernotes-recovery" */
export function recoveryFileName(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `PeerNotes recovery ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.${RECOVERY_FILE_EXT}`
}

export const RECOVERY_FILE_WARNING =
  'Anyone with this file and its password can open your account. PeerNotes never stores the password and cannot recover it. Keep the password somewhere other than the file.'
