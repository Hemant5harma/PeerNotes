// "Save image" file names (src/components/image-file-name.ts). Attachment
// names come from other space members, so only the mime picks the extension.
//
//   node --experimental-transform-types --no-warnings --loader ../../packages/shared/test/ts-extension-loader.mjs test/image-file-name.test.mjs
import assert from 'node:assert/strict'
import { imageDownloadName } from '../src/components/image-file-name.ts'

// the sender's extension never survives
assert.equal(imageDownloadName('photo.js', 'image/gif'), 'photo.gif')
assert.equal(imageDownloadName('photo.png.exe', 'image/png'), 'photo.png.png')
assert.equal(imageDownloadName('run.bat', 'image/jpeg'), 'run.jpg')
assert.equal(imageDownloadName('.js', 'image/webp'), 'Image.webp')

// normal names
assert.equal(imageDownloadName('Holiday.jpg', 'image/jpeg'), 'Holiday.jpg')
assert.equal(imageDownloadName('diagram', 'image/svg+xml'), 'diagram.svg')
assert.equal(imageDownloadName('', 'image/png'), 'Image.png')
assert.equal(imageDownloadName('pic', 'IMAGE/AVIF; q=1'), 'pic.avif')
assert.equal(imageDownloadName('scan', 'image/bmp'), 'scan.bmp')

// path and reserved characters cannot steer where or what is saved
assert.equal(imageDownloadName('..\\..\\evil.png', 'image/png'), '.._.._evil.png')
assert.equal(imageDownloadName('a:b*c?.gif', 'image/gif'), 'a_b_c_.gif')
assert.equal(imageDownloadName('trailing. .png', 'image/png'), 'trailing.png')

// unknown or non-image mimes are refused rather than guessed
for (const mime of [
  'application/x-msdownload',
  'text/html',
  'image/x-exe',
  'image/',
  '',
  'png',
  'constructor',
  '__proto__'
]) {
  assert.equal(imageDownloadName('photo.png', mime), null, mime)
}

console.log('PASS image-file-name.test.mjs')
