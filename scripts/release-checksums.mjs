import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// Hash one stream at a time so large release assets need no large buffers.
export async function releaseChecksums(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const names = entries
    .filter((entry) => entry.isFile() && entry.name !== 'SHA256SUMS')
    .map((entry) => entry.name)
    .sort()
  const lines = []
  for (const name of names) {
    if (/[\r\n\\]/.test(name)) throw new Error(`Unsupported checksum filename: ${name}`)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path.join(directory, name))) hash.update(chunk)
    lines.push(`${hash.digest('hex')}  ${name}\n`)
  }
  const sums = lines.join('')
  await writeFile(path.join(directory, 'SHA256SUMS'), sums)
  return sums
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Expected one release directory.')
    await releaseChecksums(process.argv[2])
  } catch (error) {
    console.error(`Usage: node scripts/release-checksums.mjs <dir>\n${error.message}`)
    process.exitCode = 1
  }
}
