import * as Y from 'yjs'

export const drawingHash = /^[a-f0-9]{64}$/

export function drawingAnchor(text: Y.Text, range: { from: number; to: number }) {
  return JSON.stringify([
    Y.createRelativePositionFromTypeIndex(text, range.from),
    Y.createRelativePositionFromTypeIndex(text, range.to, -1)
  ])
}

export function drawingRange(text: Y.Text, anchor: string) {
  if (!text.doc || anchor.length > 1024) return null
  try {
    const positions: unknown = JSON.parse(anchor)
    if (!Array.isArray(positions) || positions.length !== 2) return null
    const [start, end] = positions.map((position) =>
      Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(position), text.doc!)
    )
    return start?.type === text && end?.type === text && start.index < end.index
      ? { from: start.index, to: end.index }
      : null
  } catch {
    return null
  }
}

export function drawingLinkChange(
  range: { from: number; to: number } | null,
  source: string,
  oldHash: string,
  hash: string,
  insertAt: number,
  empty: boolean
) {
  if (!drawingHash.test(hash)) return null
  const link = '![Drawing](attachment:' + hash + ')'
  if (range && drawingHash.test(oldHash)) {
    const prefix = '](attachment:'
    const previous = prefix + oldHash
    const offset = source.lastIndexOf(previous)
    if (offset >= 0) {
      const from = range.from + offset + prefix.length
      return { from, to: from + oldHash.length, insert: hash }
    }
    return { ...range, insert: link }
  }
  return { from: insertAt, to: insertAt, insert: (empty ? '' : '\n\n') + link + '\n' }
}
