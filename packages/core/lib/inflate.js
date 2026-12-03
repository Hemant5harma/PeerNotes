const { Inflate } = require('fflate/browser')
const { PeerNotesError } = require('./errors')

// Deflate can expand ~1000:1, so a small input slice can still produce a large
// output chunk before ondata runs. Keep slices small so the overshoot past the
// cap stays at a few MiB.
const SLICE = 8 * 1024

// Inflate `bytes`, throwing NOTE_TOO_LARGE as soon as the output passes maxOut.
// Corrupt input throws the underlying (non NOTE_TOO_LARGE) error.
function inflateCapped(bytes, maxOut) {
  const chunks = []
  let total = 0
  let tooLarge = false
  const inf = new Inflate((chunk) => {
    if (tooLarge) return
    total += chunk.length
    if (total > maxOut) {
      tooLarge = true
      chunks.length = 0
      return
    }
    chunks.push(chunk)
  })
  const tooLargeError = () => new PeerNotesError('NOTE_TOO_LARGE', 'Decompressed data exceeds the size limit')
  const n = bytes.length
  if (n === 0) inf.push(bytes, true)
  for (let i = 0; i < n; i += SLICE) {
    const end = Math.min(i + SLICE, n)
    inf.push(bytes.subarray(i, end), end === n)
    if (tooLarge) throw tooLargeError()
  }
  if (tooLarge) throw tooLargeError()
  if (chunks.length === 1) return chunks[0]
  const out = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.length
  }
  return out
}

module.exports = { inflateCapped }
