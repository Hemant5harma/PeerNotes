import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { compile, read } from './component-harness.mjs'

const clipboard = compile(read('../src/editor/pasteImage.ts'))
function pasteFixture(getImageAsync) {
  const exports = {}
  const messages = []
  vm.runInNewContext(clipboard, { exports, require: () => ({ getImageAsync }) })
  return {
    paste: () => exports.insertImageFromClipboard((...message) => messages.push(message)),
    messages
  }
}

test('Paste image distinguishes a failed read from an empty clipboard', async () => {
  const failed = pasteFixture(async () => {
    throw new Error('Clipboard unavailable')
  })
  assert.equal(await failed.paste(), 'failed')
  assert.deepEqual(failed.messages, [])
  const empty = pasteFixture(async () => null)
  assert.equal(await empty.paste(), 'empty')
  assert.deepEqual(empty.messages, [])
})

test('Paste image sends clipboard bytes to the existing editor image command', async () => {
  const image = pasteFixture(async () => ({ data: 'data:image/png;base64,AAAA', size: { width: 3, height: 4 } }))
  assert.equal(await image.paste(), 'inserted')
  assert.equal(image.messages.length, 1)
  const [[type, command]] = image.messages
  assert.equal(type, 'command')
  assert.equal(command.name, 'insertImage')
  assert.deepEqual(JSON.parse(command.arg), {
    name: 'Pasted image',
    mime: 'image/png',
    base64: 'AAAA',
    width: 3,
    height: 4
  })
})
