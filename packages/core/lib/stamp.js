function compareStamp(a, b) {
  if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1
  if (a.writer !== b.writer) return a.writer < b.writer ? -1 : 1
  if (a.id !== b.id) return a.id < b.id ? -1 : 1
  return 0
}

function wins(candidate, current) {
  return current === null || compareStamp(candidate, current) > 0
}

function stampOf(ev) {
  return { ts: ev.orderTs ?? ev.ts, writer: ev.writer, id: ev.id }
}

module.exports = { compareStamp, wins, stampOf }
