/**
 * Pure decision helper for the background-sync toggle.
 *
 * Kept in its own file (no native module imports) so the effective-state logic
 * can be unit-tested under Node without loading `foreground.ts`.
 */

/** Compute the new effective enabled state from the requested value.
 *
 * - Turning on depends on whether the foreground service actually started.
 * - Turning off is always off.
 */
export function effectiveBackgroundSyncEnabled(on: boolean, started: boolean): boolean {
  return on ? started : false
}
