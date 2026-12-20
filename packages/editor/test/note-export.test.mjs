import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { DOMParser } from '@xmldom/xmldom'
import { buildEditorHtml } from '../build-html.mjs'
import { createNoteExportHandler } from '../src/bridge.ts'
import { parseNoteMarkdown } from '../src/markdown.ts'
import { setDiagramEngine } from '../src/mermaid-render.ts'
import { exportNoteAs } from '../src/note-export.ts'

const photo = 'a'.repeat(64)
const second = 'b'.repeat(64)
const file = 'c'.repeat(64)
const unavailable = 'd'.repeat(64)
const data = 'data:image/png;base64,YQ=='
const attachments = [
  { hash: photo, name: 'photo.png', mime: 'image/png' },
  { hash: second, name: 'other.png', mime: 'image/png' },
  { hash: file, name: 'Report.pdf', mime: 'application/pdf' },
  { hash: unavailable, name: 'missing.png', mime: 'image/png' }
]
const input = (body, options = {}) => ({
  name: 'Kitchen',
  body,
  attachments,
  noteTitles: ['Other Notes'],
  loadAttachment: async (hash) => (hash === unavailable ? null : data),
  ...options
})
const image = (alt, hash = photo) => ' ![' + alt + '](attachment:' + hash + ')'
const ref = (label, title = '') => '[pn-image-' + label + ']: ' + data + title

test('Markdown leaves attachment-free text byte-identical', async () => {
  const body =
    '\uFEFF---\r\ndraft: yes\r\n---\r\n\r\n[[Note]]  \r\n> [!note] Title\r\n> $x$\r\n' +
    '<!-- table cols=120 full -->\r\n| A |\r\n| - |\r\n| q |\r\n\r\n \t'
  assert.deepEqual(await exportNoteAs('md', input(body)), { content: body, missing: 0 })
})

test('Markdown rewrites live references in lists, quotes, tables and footnotes', async () => {
  const requested = []
  const preserved = ['---', 'title:' + image('untouched'), '---', '', '[pn-image-1]: https://example.org']
  const examples = [
    [preserved.join('\r\n'), preserved.join('\r\n')],
    ['- ![alt](attachment:' + photo + ' "A \\"quote\\"")', '- ![alt][pn-image-2]'],
    ['  > ![again][existing]', '  > ![again][pn-image-2]'],
    ['', ''],
    [
      '| ![[other.png\\|240]] |' + image('a\\|200') + ' |',
      '| ![other.png\\|240][pn-image-3] | ![a\\|200][pn-image-2] |'
    ],
    ['| --- | --- |', '| --- | --- |'],
    ['', ''],
    ['[Report.pdf](attachment:' + file + ') ![[Report.pdf]] ![Uploading…](pending:aa)', 'Report.pdf Report.pdf '],
    ['', ''],
    ['Text.[^a]', 'Text.[^a]'],
    ['', ''],
    [
      '[^a]: [' + image('inside footnote').trimStart() + '](https://example.org)',
      '[^a]: [![inside footnote][pn-image-2]](https://example.org)'
    ],
    ['', ''],
    ['    ![[other.png]]', '    ![other.png][pn-image-3]'],
    ['', ''],
    ['[existing]: attachment:' + photo, '[existing]: attachment:' + photo],
    ['', ''],
    [image('Missing', unavailable).trimStart() + ' ![[missing.png]]', 'Missing missing.png']
  ]
  const result = await exportNoteAs(
    'md',
    input(examples.map(([line]) => line).join('\r\n'), {
      loadAttachment: async (hash) => {
        requested.push(hash)
        if (hash === unavailable) throw new Error('File read failed')
        return data
      }
    })
  )
  assert.deepEqual(requested, [photo, second, unavailable])
  assert.equal(result.missing, 1)
  assert.equal(
    result.content,
    [...examples.map(([, line]) => line), '', ref(2, ' "A \\"quote\\""'), ref(3), ''].join('\r\n')
  )
  const inline = parseNoteMarkdown(result.content).find(
    (token) => token.type === 'inline' && token.content.startsWith('![alt]')
  )
  assert.equal(inline.children[0].attrGet('src'), data)
  assert.equal(inline.children[0].attrGet('title'), 'A "quote"')
})

test('Markdown leaves code, math and escaped text alone', async () => {
  const literal = image('code').trimStart()
  const body = [
    'Escaped: \\' + literal + ' and \\![[photo.png]]',
    '',
    'Inline: `' + literal + '` and $' + literal + '$',
    '',
    '    ' + literal,
    '',
    '~~~md',
    literal,
    '~~~',
    '',
    '$$',
    literal,
    '$$',
    '',
    '[^a]: `' + literal + '`',
    '',
    '    $$',
    '    ' + literal,
    '    $$'
  ].join('\n')
  assert.deepEqual(await exportNoteAs('md', input(body, { loadAttachment: assert.fail })), {
    content: body,
    missing: 0
  })
})

test('Markdown keeps definitions outside unfinished fences and display math', async () => {
  const literal = image('a').trimStart()
  for (const [open, close] of [
    ['~~~~md', '~~~~'],
    ['```mermaid', '```'],
    ['$$\nx^2', '$$']
  ]) {
    const result = await exportNoteAs('md', input(literal + '\n\n' + open + '\n' + literal))
    assert.equal(result.content, ['![a][pn-image-1]', '', open, literal, close, '', ref(1), ''].join('\n'))
    assert.equal(parseNoteMarkdown(result.content)[1].children[0].attrGet('src'), data)
  }
})

const kitchen = [
  '---',
  'summary: private',
  '---',
  '',
  '# Kitchen',
  '',
  'Literal 5 * 3 * 2, snake_case and \\*escaped\\*; ==bright== #tag.',
  'Next **bold** line with [link](https://example.com), <https://example.com>, [[Somewhere|here]], ![example](https://example.com/p.png), and $x^2$.',
  '',
  '7. First',
  '   continues',
  '   - child',
  '     - [x] done',
  '       continuation',
  '     - [ ] open',
  '8. Second',
  '',
  '> [!warning]- Careful',
  '> Quoted line',
  '> next line',
  '',
  '| Left | 中 | Last |',
  '| :--- | :--: | ---: |',
  '| 👩‍🚀 | test | 2 |',
  '| ab | é | 12 |',
  '',
  '---',
  '',
  '~~~js',
  '  a < b',
  '  keep(space)  ',
  '~~~',
  '',
  '~~~mermaid',
  'graph TD; a-->b',
  '~~~',
  '',
  '$$',
  '\\frac{1}{2}',
  '$$',
  '',
  'Foot [^x].',
  '',
  '[^x]: Footnote **text**.'
].join('\r\n')

test('Text export follows reading tokens and aligns Unicode table cells', async () => {
  const result = await exportNoteAs('txt', input(kitchen, { loadAttachment: assert.fail }))
  assert.deepEqual(result, {
    missing: 0,
    content: [
      'Kitchen',
      '',
      'Literal 5 * 3 * 2, snake_case and *escaped*; bright #tag.',
      'Next bold line with link (https://example.com), https://example.com, here, [Image: example], and x^2.',
      '',
      '7. First',
      '   continues',
      '   • child',
      '     [x] done',
      '         continuation',
      '     [ ] open',
      '8. Second',
      '',
      '> Careful',
      '> Quoted line',
      '> next line',
      '',
      'Left   中   Last',
      '----  ----  ----',
      '👩‍🚀    test     2',
      'ab     é      12',
      '',
      '--------',
      '',
      '      a < b',
      '      keep(space)  ',
      '',
      '    graph TD; a-->b',
      '',
      '\\frac{1}{2}',
      '',
      'Foot [1].',
      '',
      '[1] Footnote text.',
      ''
    ].join('\n')
  })
  const titled = await exportNoteAs(
    'txt',
    input('A note\n\n## A heading\n\n![[photo.png|120]] ![[Report.pdf]] ![[other notes]]', { name: 'Title' })
  )
  assert.equal(titled.content, 'Title\n\nA note\n\nA heading\n\n[Image: photo.png] Report.pdf Other Notes\n')
})

// xmldom handles parsing and escaping. Add the browser conveniences used by print export.
function withPrintDom(t, styles = {}) {
  const parser = new DOMParser()
  const dom = parser.parseFromString('<div></div>', 'text/html')
  const asNode = (value) => (typeof value === 'string' ? dom.createTextNode(value) : value)
  function adapt(node) {
    if (node.nodeType !== 1 && node.nodeType !== 11) return node
    const elements = () => Array.from(node.childNodes).filter((child) => child.nodeType === 1)
    Object.defineProperty(node, 'firstElementChild', { get: () => elements()[0] ?? null })
    node.append = (...children) => {
      for (const child of children) node.appendChild(asNode(child))
    }
    node.prepend = (child) => node.insertBefore(asNode(child), node.firstChild)
    node.remove = () => node.parentNode?.removeChild(node)
    node.replaceWith = (child) => node.parentNode?.replaceChild(asNode(child), node)
    node.replaceChildren = (...children) => {
      while (node.firstChild) node.removeChild(node.firstChild)
      node.append(...children)
    }
    node.querySelectorAll = (selector) => {
      const matches = (child, query) => {
        const [tag, cls] = query.split('.')
        return (
          (!tag || tag === '*' || child.localName === tag) &&
          (!cls || (child.getAttribute('class') ?? '').split(' ').includes(cls))
        )
      }
      return elements().flatMap((child) => [
        ...(selector.split(/,\s*/).some((query) => matches(child, query)) ? [child] : []),
        ...child.querySelectorAll(selector)
      ])
    }
    node.querySelector = (selector) => node.querySelectorAll(selector)[0] ?? null
    if (node.nodeType === 1) {
      node.getAttributeNames = () => Array.from(node.attributes, (attr) => attr.name)
      node.classList = { add: (name) => node.setAttribute('class', (node.getAttribute('class') ?? '') + ' ' + name) }
      for (const [property, attr] of [
        ['className', 'class'],
        ['src', 'src'],
        ['alt', 'alt']
      ]) {
        Object.defineProperty(node, property, {
          set(value) {
            node.setAttribute(attr, value)
          }
        })
      }
      Object.defineProperty(node, 'dataset', {
        get: () =>
          Object.fromEntries(
            Array.from(node.attributes)
              .filter((attr) => attr.name.startsWith('data-'))
              .map((attr) => [attr.name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), attr.value])
          )
      })
      Object.defineProperty(node, 'outerHTML', { get: () => node.toString() })
    }
    for (const child of elements()) adapt(child)
    return node
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
  t.after(() => (previous ? Object.defineProperty(globalThis, 'document', previous) : delete globalThis.document))
  globalThis.document = {
    getElementById: (id) => ({ textContent: styles[id] ?? '' }),
    createElement(name) {
      if (name !== 'template') return adapt(dom.createElementNS('http://www.w3.org/1999/xhtml', name))
      const content = adapt(dom.createDocumentFragment())
      return {
        content,
        set innerHTML(html) {
          const root = parser.parseFromString('<div>' + html + '</div>', 'text/html').documentElement
          content.replaceChildren(...Array.from(root.childNodes, (child) => adapt(dom.importNode(child, true))))
        },
        get innerHTML() {
          return Array.from(content.childNodes, (node) => node.toString()).join('')
        }
      }
    }
  }
}

test('PDF serializes static print markup with images, math, diagrams, and safe links', async (t) => {
  withPrintDom(t)
  const rendered = []
  setDiagramEngine({
    async render(id, source, theme, width) {
      rendered.push({ source, theme, width })
      if (source.includes('broken')) throw new Error('diagram failed')
      return '<svg viewBox="0 0 12 12"><path d="M0 0" onclick="bad()"/><script>bad()</script></svg>'
    }
  })
  t.after(() => setDiagramEngine(null))
  const requested = []
  const name = 'A "title" <script>alert(1)</script>'
  const body = [
    kitchen,
    '',
    image('Photo|120x85').trimStart() + ' ![[photo.png|240]]',
    image('No', unavailable).trimStart() + ' ![[missing.png]]',
    '[Report](attachment:' + file + ') ![[Other Notes]]',
    '<script>unsafe()</script> [unsafe](javascript:bad()) [safe](https://example.org)',
    '',
    '![Uploading…](pending:ab)',
    '',
    '~~~mermaid',
    'broken <script>',
    '~~~'
  ].join('\n')
  const { content, missing } = await exportNoteAs(
    'pdf',
    input(body, {
      name,
      loadAttachment: async (hash) => {
        requested.push(hash)
        return hash === unavailable ? 'data:text/html;base64,PHNjcmlwdD4=' : data
      }
    })
  )
  assert.equal(missing, 1)
  assert.deepEqual(requested, [photo, unavailable])
  for (const expected of [
    /^<article class="pn-print-doc"/,
    /<h1>A "title" &lt;script(?:&gt;|>)/,
    /src="data:image\/png;base64,YQ==" alt="Photo" style="width:120px;height:auto;aspect-ratio:120\/85;max-width:100%"/,
    /alt="photo.png" style="width:240px/,
    /\[Image unavailable: No\].*\[Image unavailable: missing.png\]/,
    /<details[^>]*open=""/,
    /<summary class="callout-title">Careful<\/summary>/,
    /<span class="wikilink">here<\/span>/,
    /<span class="tag">#tag<\/span>/,
    /href="#pn-fn-1"/,
    /href="https:\/\/example.org">safe</,
    /class="katex"/,
    /<svg viewBox="0 0 12 12"/,
    /<pre[^>]*><code>broken &lt;script(?:&gt;|>)/,
    /<input[^>]*checked=/
  ])
    assert.match(content, expected)
  assert.doesNotMatch(
    content,
    /<script|onclick=|href="javascript:|<button|tabindex|pn-code-copy|example.com\/p\.png"|pending:|class="pn-embed-action"|pn-footnote-back/
  )
  assert.equal(rendered.length, 2)
  assert.ok(rendered.every(({ theme, width }) => theme === 'default' && width > 0))
})

test('PDF skips a duplicate first h1 and loads web images only by choice', async (t) => {
  withPrintDom(t)
  const body = '# Kitchen\n\n![web](https://example.org/p.png)\n\n![relative](path.png)'
  const off = await exportNoteAs('pdf', input(body))
  const on = await exportNoteAs('pdf', input(body, { webImages: true }))
  assert.equal((off.content.match(/<h1>/g) ?? []).length, 1)
  assert.doesNotMatch(off.content, /<img/)
  assert.match(on.content, /<img src="https:\/\/example\.org\/p\.png"/)
  assert.doesNotMatch(on.content, /src="path\.png"/)
  const h2 = await exportNoteAs('pdf', input('## Kitchen'))
  assert.match(h2.content, /<h1>Kitchen<\/h1><h2>Kitchen<\/h2>/)
})

test('Android reuses resident print CSS and adds the KaTeX fonts when needed', async (t) => {
  const page = buildEditorHtml('/* shell */')
  const styles = Object.fromEntries(
    Array.from(page.matchAll(/<style id="([^"]+)"[^>]*>([\s\S]*?)<\/style>/g), ([, id, css]) => [id, css])
  )
  withPrintDom(t, styles)
  assert.match(styles['pn-source-serif'], /data:font\/woff2;base64,/)
  assert.match(styles['pn-katex-css'], /data:font\/woff2;base64,/)
  assert.doesNotMatch(styles['pn-katex-css'], /url\(fonts\//)
  assert.equal(styles['pn-print-css'], readFileSync(new URL('../src/print.css', import.meta.url), 'utf8'))
  const print = (body) =>
    new Promise((resolve) => {
      const handle = createNoteExportHandler((msg) => resolve(msg.payload))
      handle({ type: 'exportNote', payload: { id: '1', format: 'pdf', name: '"</title><script>bad()</script>', body } })
    })
  const plain = await print('A **note**')
  const math = await print('With $x^2$.')
  assert.equal(plain.missing, 0)
  assert.match(plain.content, /^<!doctype html>\n<html><head><meta charset="utf-8">/)
  assert.match(plain.content.slice(0, 180), /<title[^>]*>"&lt;\/title(?:&gt;|>)&lt;script(?:&gt;|>)/)
  assert.match(plain.content, /@page \{\s*margin: 18mm/)
  assert.match(plain.content, /Source Serif 4 Variable/)
  assert.doesNotMatch(plain.content, /KaTeX_Main|<script/)
  assert.match(math.content, /KaTeX_Main/)
  assert.match(math.content, /<\/article><\/body><\/html>$/)
})
