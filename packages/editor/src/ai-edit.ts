import type { Doc, Text, UndoManager } from 'yjs'

export type AiEdit = { from: number; to: number; expected: string; insert: string; expectedLength?: number }
export type EditorSelection = { from: number; to: number; text: string }

type Change = { from: number; to: number; insert: string }

function splitsSurrogate(text: string, offset: number): boolean {
  return (text.charCodeAt(offset - 1) & 0xfc00) === 0xd800 && (text.charCodeAt(offset) & 0xfc00) === 0xdc00
}

function trimChange(from: number, before: string, after: string): Change | undefined {
  if (before === after) return
  let start = 0
  const length = Math.min(before.length, after.length)
  while (start < length && before[start] === after[start]) start++
  if (splitsSurrogate(before, start) || splitsSurrogate(after, start)) start--
  let end = 0
  while (end < length - start && before[before.length - end - 1] === after[after.length - end - 1]) end++
  if (splitsSurrogate(before, before.length - end) || splitsSurrogate(after, after.length - end)) end--
  return { from: from + start, to: from + before.length - end, insert: after.slice(start, after.length - end) }
}

function changesForEdit({ from, expected, insert }: AiEdit): Change[] {
  // Keep newlines on their lines so matching a line also preserves its Yjs IDs.
  const oldLines = expected.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const newLines = insert.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const changes: Change[] = []
  let i = 0
  let j = 0
  let oldEnd = oldLines.length
  let newEnd = newLines.length
  let offset = from
  while (i < oldEnd && j < newEnd && oldLines[i] === newLines[j]) {
    offset += oldLines[i++].length
    j++
  }
  while (i < oldEnd && j < newEnd && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--
    newEnd--
  }
  let oldStart = i
  let newStart = j
  const flush = () => {
    const before = oldLines.slice(oldStart, i).join('')
    const after = newLines.slice(newStart, j).join('')
    const change = trimChange(offset, before, after)
    if (change) changes.push(change)
    offset += before.length
  }
  const match = () => {
    flush()
    offset += oldLines[i++].length
    j++
    oldStart = i
    newStart = j
  }
  const first = i
  const width = newEnd - j + 1
  if (i < oldEnd && j < newEnd && (oldEnd - i + 1) * width <= 1_000_000) {
    // Longest common subsequence, as in the note history line diff.
    const lengths = new Uint32Array((oldEnd - i + 1) * width)
    const cell = (a: number, b: number) => (a - first) * width + b - first
    for (let a = oldEnd - 1; a >= i; a--) {
      for (let b = newEnd - 1; b >= j; b--) {
        lengths[cell(a, b)] =
          oldLines[a] === newLines[b]
            ? 1 + lengths[cell(a + 1, b + 1)]
            : Math.max(lengths[cell(a + 1, b)], lengths[cell(a, b + 1)])
      }
    }
    while (i < oldEnd && j < newEnd) {
      if (oldLines[i] === newLines[j]) match()
      else if (lengths[cell(i + 1, j)] >= lengths[cell(i, j + 1)]) i++
      else j++
    }
  } else if (i < oldEnd && j < newEnd) {
    // Keep ordered matching lines without allocating a quadratic table for long notes.
    const positions = new Map<string, number[]>()
    for (let k = j; k < newEnd; k++) {
      const line = newLines[k]
      const indexes = positions.get(line)
      if (indexes) indexes.push(k)
      else positions.set(line, [k])
    }
    for (; i < oldEnd && j < newEnd;) {
      const indexes = positions.get(oldLines[i]) ?? []
      let lo = 0
      let hi = indexes.length
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2)
        if (indexes[mid] < j) lo = mid + 1
        else hi = mid
      }
      if (lo === indexes.length) i++
      else {
        j = indexes[lo]
        match()
      }
    }
  }
  i = oldEnd
  j = newEnd
  flush()
  return changes
}

/** The editor checks write access before calling this with its live Y.Text. */
export function applyAiEdit(doc: Doc, text: Text, undo: UndoManager, edit: AiEdit): boolean {
  const { from, to, expected, insert, expectedLength } = edit
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from < 0 ||
    to < from ||
    to > text.length ||
    (expectedLength !== undefined && expectedLength !== text.length) ||
    typeof expected !== 'string' ||
    typeof insert !== 'string' ||
    /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(insert)
  )
    return false
  const current = text.toString()
  if (splitsSurrogate(current, from) || splitsSurrogate(current, to) || current.slice(from, to) !== expected)
    return false
  const changes = changesForEdit(edit)
  if (!changes.length) return true

  undo.stopCapturing()
  try {
    doc.transact(() => {
      // Work backwards so all offsets keep referring to the original snapshot.
      for (const change of changes.reverse()) {
        if (change.to > change.from) text.delete(change.from, change.to - change.from)
        if (change.insert) text.insert(change.from, change.insert)
      }
    })
  } finally {
    undo.stopCapturing()
  }
  return true
}
