import assert from 'node:assert/strict'
import { test } from 'node:test'
import { autocompletion, CompletionContext, completionKeymap } from '@codemirror/autocomplete'
import { markdown } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import { frontMatterExtension } from '../src/front-matter-parser.ts'
import { slashCompletion } from '../src/slash.ts'
import { wikilinkCompletion } from '../src/wikilink-complete.ts'
import { renderMarkdown } from '../src/markdown.ts'
import { linkAtPosition } from '../src/live-preview-plan.ts'
import { parseLiveMarkdown } from '../src/live-preview-scan.ts'
import { splitWikilinkTarget } from '../../shared/src/note-info.ts'

function completionView(doc, pos = doc.length) {
  return {
    state: EditorState.create({
      doc,
      selection: { anchor: pos },
      extensions: [markdown({ extensions: [frontMatterExtension] }), autocompletion()]
    }),
    dispatch(spec) {
      this.state = this.state.update(spec).state
    }
  }
}

function context(view) {
  return new CompletionContext(view.state, view.state.selection.main.head, false)
}

function accept(view, result, label) {
  const option = result?.options.find((item) => item.label === label)
  assert.ok(option, 'completion offers ' + label)
  option.apply(view, option, result.from, view.state.selection.main.head)
  return view.state.doc.toString()
}

const slash = slashCompletion()

test('slash menu skips fenced, inline and indented code and front matter', () => {
  for (const doc of [
    '```js /code',
    '~~~ /code',
    '~~~\n/code',
    '> ```js /code',
    '    /code',
    '\t/code',
    'x ` /code`',
    '---\nkey: /code\n---'
  ]) {
    const view = completionView(doc, doc.indexOf('/code') + 5)
    assert.equal(slash(context(view)), null, doc)
  }
  assert.ok(slash(context(completionView('~~~\ncode\n~~~\n\n/h1'))))
  assert.ok(slash(context(completionView('x `code` /h1'))))
})

test('slash menu filters labels and keyword aliases as the user types', () => {
  for (const [query, label] of [
    ['/h1', 'Heading 1'],
    ['/link to', 'Link to note'],
    ['/todo', 'Checkbox'],
    ['/code', 'Code block']
  ]) {
    assert.equal(slash(context(completionView(query))).options[0].label, label)
  }
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'Escape']) {
    assert.ok(completionKeymap.some((binding) => binding.key === key))
  }
})

test('slash menu calls the available host pickers and clears the trigger', () => {
  const unhosted = slash(context(completionView('/'))).options.map((option) => option.label)
  assert.ok(!unhosted.includes('Image'))
  assert.ok(!unhosted.includes('Attachment'))
  const picked = []
  const pickerSlash = slashCompletion({
    onPickImage: () => picked.push('image'),
    onPickAttachment: () => picked.push('attachment')
  })
  for (const [id, label] of [
    ['image', 'Image'],
    ['attachment', 'Attachment']
  ]) {
    const view = completionView('/' + id)
    assert.equal(accept(view, pickerSlash(context(view)), label), '')
  }
  assert.deepEqual(picked, ['image', 'attachment'])
})

test('Link to note inserts the trigger and explicitly starts completion', () => {
  const view = completionView('/link')
  const dispatch = view.dispatch
  const effects = []
  view.dispatch = function (spec) {
    if (spec.effects) effects.push(spec.effects)
    dispatch.call(this, spec)
  }
  assert.equal(accept(view, slash(context(view)), 'Link to note'), '[[')
  assert.equal(effects.length, 1)
})

test('Footnote inserts an unused reference and appends its definition', () => {
  const view = completionView('Text /footnote\n\nOther[^1].\n\n[^1]: Existing', 14)
  assert.equal(accept(view, slash(context(view)), 'Footnote'), 'Text [^2]\n\nOther[^1].\n\n[^1]: Existing\n\n[^2]: ')
  assert.equal(view.state.selection.main.head, view.state.doc.length)
})

test('slash divider after a paragraph inserts a blank line', () => {
  const view = completionView('Text /divider')
  const doc = accept(view, slash(context(view)), 'Divider')
  assert.equal(doc, 'Text \n\n---\n')
  assert.doesNotMatch(renderMarkdown(doc).html, /<h2/)
})

test('block slash commands keep their quote and list containers and caret', () => {
  const table = ['| Column 1 | Column 2 |', '| --- | --- |', '|  |  |', '|  |  |']
  for (const [before, first, continuation, tags] of [
    ['> ', '> ', '> ', /<blockquote>\s*<table>/],
    ['- ', '- ', '  ', /<li>\s*<table>/],
    ['> 12. ', '> 12. ', '>     ', /<blockquote>[\s\S]*<li>\s*<table>/],
    ['- Item\n\n  ', '- Item\n\n  ', '  ', /<li>[\s\S]*<table>/],
    ['> Keep ', '> Keep \n> ', '> ', /<blockquote>[\s\S]*<table>/]
  ]) {
    const view = completionView(before + '/table')
    const doc = accept(view, slash(context(view)), 'Table')
    assert.equal(doc, first + table.join('\n' + continuation), before)
    assert.equal(view.state.selection.main.head, first.length + 2, before)
    assert.match(renderMarkdown(doc).html, tags)
  }
  const view = completionView('> - /code')
  const doc = accept(view, slash(context(view)), 'Code block')
  assert.equal(doc, '> - ```\n>   \n>   ```')
  assert.equal(view.state.selection.main.head, '> - ```\n>   '.length)

  const divider = completionView('- /divider')
  assert.match(renderMarkdown(accept(divider, slash(context(divider)), 'Divider')).html, /<li>\s*<hr>/)
})

test('wikilink title completion replaces the whole target and preserves aliases and headings', async () => {
  const wiki = wikilinkCompletion(() => () => ['Project'])
  for (const [doc, pos, expected] of [
    ['[[Pro|Alias]]', 5, '[[Project|Alias]]'],
    ['[[ProjeXct]]', 7, '[[Project]]'],
    ['[[Pro#Plan|Alias]]', 5, '[[Project#Plan|Alias]]'],
    ['[[Pro]] next', 5, '[[Project]] next']
  ]) {
    const view = completionView(doc, pos)
    assert.equal(accept(view, await wiki(context(view)), 'Project'), expected)
  }
})

test('completed titles with escaped delimiters round-trip in Live and Reading', async () => {
  for (const [title, escaped] of [
    ['A|B', 'A\\|B'],
    ['A#B', 'A\\#B'],
    ['A]B', 'A\\]B'],
    ['A[B', 'A\\[B'],
    ['A\\B', 'A\\\\B']
  ]) {
    const wiki = wikilinkCompletion(() => () => [title])
    const view = completionView('[[A')
    const doc = accept(view, await wiki(context(view)), title)
    assert.equal(doc, '[[' + escaped + ']]')
    const html = renderMarkdown(doc).html
    assert.ok(html.includes('data-wikilink="' + escaped + '"'))
    assert.ok(html.includes('>' + title + '</a>'))
    assert.ok(!html.includes('data-wikilink-heading'))
    const { tree, references } = parseLiveMarkdown(doc)
    const live = linkAtPosition(tree, (from, to) => doc.slice(from, to), references, 2)
    assert.deepEqual(splitWikilinkTarget(live.target), { page: title, heading: '' })
  }
})

test('wikilink completion offers local and cross-note headings after #', async () => {
  const wiki = wikilinkCompletion(
    () => () => ['A#B'],
    (title) => {
      assert.equal(title, 'A#B')
      return ['Planning [R&D]', 'Timeline']
    }
  )
  const local = completionView('# Overview\n\n[[#')
  assert.equal(accept(local, await wiki(context(local)), 'Overview'), '# Overview\n\n[[#Overview]]')
  const doc = '[[A\\#B#PlaX|Label]]'
  const remote = completionView(doc, doc.indexOf('X'))
  assert.equal(accept(remote, await wiki(context(remote)), 'Planning [R&D]'), '[[A\\#B#Planning \\[R&D\\]|Label]]')
})
