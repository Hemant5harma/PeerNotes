const b4a = require('b4a')

function createDecoder(onMessage) {
  // bytes of the unfinished line; concatenated once, when its '\n' arrives
  let pending = []
  let carry = null // unscanned rest of a chunk whose onMessage threw
  return function push(chunk) {
    if (carry !== null) {
      chunk = b4a.concat([carry, chunk])
      carry = null
    }
    let start = 0
    let i
    while ((i = b4a.indexOf(chunk, 10, start)) !== -1) {
      // 10 = '\n'
      pending.push(chunk.subarray(start, i))
      const line = b4a.toString(pending.length === 1 ? pending[0] : b4a.concat(pending), 'utf-8')
      pending = []
      start = i + 1
      if (line.trim() === '') continue
      let msg
      try {
        msg = JSON.parse(line)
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

function encode(msg) {
  return b4a.from(JSON.stringify(msg) + '\n')
}

module.exports = { createDecoder, encode }
