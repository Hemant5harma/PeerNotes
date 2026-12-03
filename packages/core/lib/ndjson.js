const b4a = require('b4a')

function createDecoder(onMessage) {
  let buf = b4a.alloc(0)
  return function push(chunk) {
    buf = b4a.concat([buf, chunk])
    let i
    while ((i = b4a.indexOf(buf, 10)) !== -1) {
      // 10 = '\n'
      const line = b4a.toString(buf.subarray(0, i), 'utf-8')
      buf = buf.subarray(i + 1)
      if (line.trim() === '') continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      onMessage(msg)
    }
  }
}

function encode(msg) {
  return b4a.from(JSON.stringify(msg) + '\n')
}

module.exports = { createDecoder, encode }
