// NDJSON framing for the Bare worklet IPC (typed copy of packages/core/lib/ndjson.js).
// Splitting on byte `\n` is safe for UTF-8 (0x0A never appears inside a
// multi-byte character) and JSON.stringify never emits a raw newline.

import b4a from 'b4a'

/** Any decoded NDJSON message: `{ t: 'req'|'res'|'evt', ... }`. */
export type IpcMessage = Record<string, unknown>

/**
 * Returns a `push(chunk)` function that buffers arbitrary chunks of bytes and
 * emits one parsed message per non-empty, valid JSON line.
 */
export function createDecoder(onMessage: (msg: IpcMessage) => void): (chunk: Uint8Array) => void {
  // bytes of the unfinished line; concatenated once, when its '\n' arrives
  let pending: Uint8Array[] = []
  let carry: Uint8Array | null = null // unscanned rest of a chunk whose onMessage threw

  return function push(chunk: Uint8Array): void {
    if (carry !== null) {
      chunk = b4a.concat([carry, chunk])
      carry = null
    }

    let start = 0
    let i: number
    while ((i = b4a.indexOf(chunk, 10, start)) !== -1) {
      // 10 = '\n'
      pending.push(chunk.subarray(start, i))
      const line = b4a.toString(pending.length === 1 ? pending[0] : b4a.concat(pending), 'utf-8')
      pending = []
      start = i + 1
      if (line.trim() === '') continue

      let msg: IpcMessage
      try {
        msg = JSON.parse(line) as IpcMessage
      } catch {
        continue
      }
      try {
        onMessage(msg)
      } catch (err) {
        // like before: the rest of this chunk is decoded on the next push
        carry = b4a.from(chunk.subarray(start))
        throw err
      }
    }
    if (start < chunk.byteLength) pending.push(b4a.from(chunk.subarray(start))) // copy: the caller may reuse chunk
  }
}

/** Encode one message as a newline-terminated JSON line. */
export function encode(msg: unknown): Uint8Array {
  return b4a.from(JSON.stringify(msg) + '\n')
}
