// NDJSON framing for the Bare worklet IPC (typed copy of packages/core/lib/ndjson.js).
// Splitting on byte `\n` is safe for UTF-8 (0x0A never appears inside a
// multi-byte character) and JSON.stringify never emits a raw newline.

import b4a from 'b4a'

/** Any decoded NDJSON message: `{ t: 'req'|'res'|'evt', ... }`. */
export type IpcMessage = Record<string, any>

/**
 * Returns a `push(chunk)` function that buffers arbitrary chunks of bytes and
 * emits one parsed message per non-empty, valid JSON line.
 */
export function createDecoder(onMessage: (msg: IpcMessage) => void): (chunk: Uint8Array) => void {
  let buf: Uint8Array = b4a.alloc(0)

  return function push(chunk: Uint8Array): void {
    buf = b4a.concat([buf, chunk])

    let i: number
    while ((i = b4a.indexOf(buf, 10)) !== -1) {
      // 10 = '\n'
      const line = b4a.toString(buf.subarray(0, i), 'utf-8')
      buf = buf.subarray(i + 1)
      if (line.trim() === '') continue

      let msg: IpcMessage
      try {
        msg = JSON.parse(line) as IpcMessage
      } catch {
        continue
      }
      onMessage(msg)
    }
  }
}

/** Encode one message as a newline-terminated JSON line. */
export function encode(msg: unknown): Uint8Array {
  return b4a.from(JSON.stringify(msg) + '\n')
}
