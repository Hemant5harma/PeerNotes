// Pure block helpers: tables, front matter, callouts, web-image placeholders
// (src/live-preview-blocks.ts). Runs in Node, no DOM or CodeMirror.

import assert from 'node:assert/strict'
import {
  calloutHeader,
  calloutKind,
  escapeHtml,
  frontMatterTouched,
  imageHost,
  imagePlaceholderText,
  isRemoteImageUrl,
  renderCellHtml,
  scanFrontMatter,
  scanMermaidBlocks,
  scanTables,
  splitRow
} from '../src/live-preview-blocks.ts'

// --- escaping ---------------------------------------------------------------
assert.equal(escapeHtml(`<a href="x">&'`), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;')
assert.equal(renderCellHtml('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;')
assert.equal(
  renderCellHtml('**b** *i* `<c>` ~~s~~ ==h=='),
  '<strong>b</strong> <em>i</em> <code>&lt;c&gt;</code> <del>s</del> <mark>h</mark>'
)
assert.equal(renderCellHtml('[x](javascript:alert(1))'), '[x](javascript:alert(1))', 'non-http links stay text')
assert.equal(
  renderCellHtml('[x](https://a.b/c?d=1&e=2)'),
  '<a href="https://a.b/c?d=1&amp;e=2" rel="noopener noreferrer">x</a>'
)
assert.equal(
  renderCellHtml('[[Note|alias]] and [[Plain]]'),
  '<span class="peernotes-wikilink">alias</span> and <span class="peernotes-wikilink">Plain</span>'
)
assert.equal(renderCellHtml('a \\| b'), 'a | b')
assert.equal(renderCellHtml('`a` ** `b`'), '<code>a</code> ** <code>b</code>')

// --- splitRow ---------------------------------------------------------------
assert.deepEqual(
  splitRow('| a | b |', 10).map((c) => c.text),
  ['a', 'b']
)
assert.deepEqual(
  splitRow('a | b', 0).map((c) => c.text),
  ['a', 'b']
)
assert.deepEqual(
  splitRow('| a \\| b | c |', 0).map((c) => c.text),
  ['a \\| b', 'c']
)
assert.deepEqual(
  splitRow('| | x |', 0).map((c) => c.text),
  ['', 'x']
)
const cells = splitRow('| ab | cd |', 5)
assert.equal(cells[0].from, 5 + 2)
assert.equal(cells[0].to, 5 + 4)

// --- tables -----------------------------------------------------------------
const doc = [
  'Intro',
  '',
  '| Name | Qty | Note |',
  '| :--- | ---: | :---: |',
  '| Apple | 3 | red |',
  '| Pear | 10 |',
  '',
  'after',
  '```',
  '| not | a table |',
  '| --- | --- |',
  '```',
  '',
  '| a | b |',
  '|---|',
  '',
  'x | y',
  '--|--',
  '1 | 2'
].join('\n')
const tables = scanTables(doc)
assert.equal(tables.length, 2, 'fenced and mismatched tables are skipped')
const t = tables[0]
assert.deepEqual(t.align, ['left', 'right', 'center'])
assert.deepEqual(
  t.header.map((c) => c.text),
  ['Name', 'Qty', 'Note']
)
assert.equal(t.rows.length, 2)
assert.equal(
  doc.slice(t.from, t.to),
  ['| Name | Qty | Note |', '| :--- | ---: | :---: |', '| Apple | 3 | red |', '| Pear | 10 |'].join('\n')
)
assert.equal(doc.slice(t.rows[0][0].from, t.rows[0][0].to), 'Apple')
assert.equal(tables[1].header.map((c) => c.text).join(), 'x,y', 'pipe-less-edges table')
assert.equal(scanTables('| a |\n| - |\n| 1 |').length, 1)
assert.deepEqual(scanTables('    | a |\n    | - |'), [], 'indented code is not a table')
assert.deepEqual(scanTables('> | a |\n> | - |'), [], 'quoted tables are not widgets')
assert.equal(scanTables('---\na: b | c\n---\n| x |\n| - |').length, 1, 'front matter is skipped, table after it found')

// --- front matter -----------------------------------------------------------
const fmText = '---\ntitle: x\ntags: [a, b]\n# comment\n- item: y\n---\n# Heading'
const fm = scanFrontMatter(fmText)
assert.ok(fm)
assert.equal(fm.from, 0)
assert.equal(fmText.slice(fm.from, fm.to), '---\ntitle: x\ntags: [a, b]\n# comment\n- item: y\n---')
assert.equal(fm.keys, 2)
assert.equal(fmText.slice(fm.caret - 8, fm.caret), 'title: x', 'caret target = end of the first property line')
assert.equal(scanFrontMatter('---\nno close'), null)
assert.equal(
  scanFrontMatter('---\n# Title\n\nKeep this.\n\n---\nTail'),
  null,
  'Live keeps text between horizontal rules'
)
assert.equal(scanFrontMatter('---\n# Title\n---\nTail'), null, 'comments alone do not make front matter')
assert.equal(
  scanFrontMatter('---\ntitle: x\nKeep this.\n---'),
  null,
  'a key does not make unindented prose front matter'
)
assert.equal(scanFrontMatter('---\n- orphan\nkey: value\n---'), null, 'list items need a preceding key')
assert.equal(scanFrontMatter('---\n  orphan\nkey: value\n---'), null, 'indented lines need a preceding key')
assert.equal(scanFrontMatter('---\nhttps://example.com\n---'), null, 'a bare URL is not a property')
assert.equal(scanFrontMatter('---\n---')?.keys, 0, 'empty front matter is accepted')
assert.equal(
  scanFrontMatter('---\ntags:\n- a\n  # comment\n  - b\n---')?.keys,
  1,
  'continuations of a property are accepted'
)
assert.equal(scanFrontMatter('text\n---\na: b\n---'), null)
assert.equal(scanFrontMatter('---\na: b\n---').to, 12, 'closing line without trailing newline')
assert.equal(frontMatterTouched([{ from: 0, to: 0 }], fm), false, 'a caret resting at 0 does not expand')
assert.equal(frontMatterTouched([{ from: 6, to: 6 }], fm), true)
assert.equal(frontMatterTouched([{ from: fm.to, to: fm.to }], fm), true)
assert.equal(frontMatterTouched([{ from: fm.to + 1, to: fm.to + 1 }], fm), false, 'start of the body line is outside')
assert.equal(frontMatterTouched([{ from: 0, to: 4 }], fm), true, 'a selection starting at 0 expands')

// --- callouts ---------------------------------------------------------------
const c = calloutHeader('> [!tip]- My title')
assert.equal(c.type, 'tip')
assert.equal(c.kind, 'tip')
assert.equal(c.fold, '-')
assert.equal(c.title, 'My title')
assert.equal('> [!tip]- My title'.slice(c.markerFrom, c.markerTo), '[!tip]- ')
assert.equal(calloutHeader('> [!NOTE]').title, '')
assert.equal(calloutHeader('> [!NOTE]').defaultTitle, 'Note')
assert.equal(calloutHeader('>[!warning]Careful').title, 'Careful')
assert.equal(calloutHeader('> plain quote'), null)
assert.equal(calloutHeader('[!note] no quote'), null)
assert.equal(calloutKind('caution'), 'warning')
assert.equal(calloutKind('weird-type'), 'note')
for (const k of ['note', 'tip', 'info', 'warning', 'danger', 'success', 'question', 'quote']) {
  assert.equal(calloutKind(k.toUpperCase()), k)
}

// --- web images -------------------------------------------------------------
assert.equal(isRemoteImageUrl('https://x.com/a.png'), true)
assert.equal(isRemoteImageUrl('HTTP://x.com/a.png'), true)
assert.equal(isRemoteImageUrl('//x.com/a.png'), true)
assert.equal(isRemoteImageUrl('data:image/png;base64,AAAA'), false)
assert.equal(imageHost('https://cdn.example.org:8080/a/b.png?x=1'), 'cdn.example.org')
assert.equal(imagePlaceholderText('https://cdn.example.org/a.png'), 'Image from cdn.example.org — hidden')
assert.equal(imagePlaceholderText('https://'), 'Image from the web — hidden')

// --- mermaid fences ----------
{
  const F = '`'.repeat(3)
  const fence = `${F}mermaid\ngraph TD\n  A-->B\n${F}`
  const text = `intro\n${fence}\nafter\n`
  const [b, ...rest] = scanMermaidBlocks(text)
  assert.equal(rest.length, 0)
  assert.equal(b.source, 'graph TD\n  A-->B')
  assert.equal(text.slice(b.from, b.to), fence)
  assert.equal(text.slice(b.sourceFrom, b.sourceFrom + 5), 'graph')
  assert.equal(scanMermaidBlocks('~~~mermaid\nx\n~~~').length, 1, 'tilde fence')
  assert.equal(scanMermaidBlocks(`${F}mermaid title\nx\n${F}`)[0].source, 'x', 'extra info words allowed')
  assert.equal(scanMermaidBlocks(`${F}js\nx\n${F}`).length, 0, 'other languages stay code')
  assert.equal(scanMermaidBlocks(`${F}Mermaid\nx\n${F}`).length, 0, 'exact word, like the reading renderer')
  assert.equal(scanMermaidBlocks(`${F}mermaid\nx\n`).length, 0, 'unclosed fence ignored')
  assert.equal(scanMermaidBlocks(`${F}\`md\n${F}mermaid\nx\n${F}\n${F}\``).length, 0, 'fence inside a longer fence')
  assert.equal(scanMermaidBlocks(`---\nkey: 1\n---\n${F}mermaid\nx\n${F}`).length, 1, 'after front matter')
  assert.equal(
    scanMermaidBlocks(`---\nproperty: |\n  ${F}mermaid\n  x\n  ${F}\n---\n`).length,
    0,
    'inside front matter'
  )
  assert.equal(
    scanMermaidBlocks(`---\n${F}mermaid\nx\n${F}\n---\n`).length,
    1,
    'inside the body between horizontal rules'
  )
  assert.equal(scanMermaidBlocks(`${F}mermaid\n${F}`)[0].source, '', 'empty diagram')
  assert.equal(scanMermaidBlocks(`${F}mermaid\nx\n${F}  `).length, 1, 'trailing spaces after the closing fence')
  assert.equal(
    scanMermaidBlocks(`${F}mermaid\na\n${F}\n\n${F}mermaid\nb\n${F}`)
      .map((m) => m.source)
      .join(),
    'a,b',
    'two diagrams'
  )
}

console.log('PASS blocks.test.mjs')
