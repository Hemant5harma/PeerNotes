import { Paths } from 'expo-file-system'
import * as LegacyFileSystem from 'expo-file-system/legacy'

export function getStorageDir(): string {
  let uri = ''
  try {
    const candidate = Paths.document.uri
    if (typeof candidate === 'string' && candidate !== '') uri = candidate
  } catch {
    // New Paths API unavailable — fall back to the legacy API.
  }

  if (!uri) {
    uri = (LegacyFileSystem as { documentDirectory?: string | null }).documentDirectory ?? ''
  }

  let p = uri
  if (p.startsWith('file://')) p = p.slice('file://'.length)
  try {
    p = decodeURIComponent(p)
  } catch {
    // The path keeps its original spelling if decoding fails.
  }
  while (p.endsWith('/')) p = p.slice(0, -1)
  return p + '/peernotes'
}
