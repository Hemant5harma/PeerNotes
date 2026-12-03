// Orders use code-unit comparison, matching the ordering of persisted strings.
function compareFolders(a, b) {
  const order = a.order < b.order ? -1 : a.order > b.order ? 1 : 0
  return (
    order ||
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
    (a.folderId < b.folderId ? -1 : a.folderId > b.folderId ? 1 : 0)
  )
}

// Fractional keys between two lexicographic bounds (null means unbounded).
function orderBetween(a, b) {
  if (a === null && b === null) return 'a0'
  if (b !== null && a !== null && a >= b) throw new Error('Invalid order bounds')
  const lower = a || ''
  if (b === null) {
    // Increment with carry instead of appending on every create. This also
    // accepts legacy/custom keys up to the schema's 200-character limit.
    for (let i = lower.length - 1; i >= 0; i--) {
      if (lower.charCodeAt(i) < 65535) return lower.slice(0, i) + String.fromCharCode(lower.charCodeAt(i) + 1)
    }
    if (lower.length < 200) return lower + '0'
    throw new Error('Order key exceeds the size limit')
  }
  let i = 0
  while (i < lower.length && lower[i] === b[i]) i++
  const prefix = lower.slice(0, i)
  const lo = i < lower.length ? lower.charCodeAt(i) : -1
  const hi = b.charCodeAt(i)
  if (hi - lo > 1) return prefix + String.fromCharCode(Math.floor((lo + hi) / 2))
  if (lo === -1) {
    const candidate = b.slice(0, -1)
    if (candidate > lower) return candidate
    throw new Error('No order key between bounds')
  }
  const candidate = prefix + lower[i] + orderBetween(lower.slice(i + 1), null)
  if (candidate.length > 200) throw new Error('Order key exceeds the size limit')
  return candidate
}

module.exports = { compareFolders, orderBetween }
