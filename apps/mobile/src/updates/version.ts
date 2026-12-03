// Keep the small feed-decision parser aligned with core/lib/updates.js.
// Trust is established separately by updates.verifyFile before installation.
function parseVersion(value: string): (number | null)[] {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.(0|[1-9]\d*))?$/.exec(value)
  if (!match) throw new Error('Invalid app version')
  const parts = match.slice(1).map((part) => (part === undefined ? null : Number(part)))
  if (parts.some((part) => part !== null && !Number.isSafeInteger(part))) throw new Error('Invalid app version')
  return parts
}

export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a)
  const right = parseVersion(b)
  for (let i = 0; i < 4; i++) {
    if (left[i] === right[i]) continue
    if (left[i] === null) return 1
    if (right[i] === null) return -1
    return left[i]! < right[i]! ? -1 : 1
  }
  return 0
}
