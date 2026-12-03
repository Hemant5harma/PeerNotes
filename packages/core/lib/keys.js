// View keys per space.
// Kept separate from keys.js (v1) for the migration window.

module.exports = {
  META: 'meta',
  DIGEST: 'digest',
  ORDER: 'order',
  person: (p) => 'person/' + p,
  device: (w) => 'device/' + w,
  folder: (f) => 'folder/' + f,
  note: (n) => 'note/' + n,
  // note.update events are stored keyed by their (deterministic) event id;
  // the ys/ snapshot is the "merge on read" fallback optimization.
  yu: (n, e) => 'yu/' + n + '/' + e,
  ys: (n) => 'ys/' + n,
  ver: (n, ts16, id) => 'ver/' + n + '/' + ts16 + '/' + id,
  att: (h) => 'att/' + h,
  keys: (s) => 'keys/' + s,
  req: (w, s) => 'req/' + w + (s ? '/' + s : ''),
  settings: (k) => 'settings/' + k,
  theme: (id) => 'theme/' + id,
  snippet: (id) => 'snippet/' + id,
  smart: (id) => 'smart/' + id,
  ev: (k) => 'ev/' + k,
  invalid: (k) => 'invalid/' + k,
  prefixRange(prefix) {
    const last = prefix.charCodeAt(prefix.length - 1)
    return { gte: prefix, lt: prefix.slice(0, -1) + String.fromCharCode(last + 1) }
  }
}
