export const FRONT_MATTER_RE: RegExp
export const FRONT_MATTER_KEY_RE: RegExp

export function findFrontMatter(
  text: string,
  allowYamlEnd?: boolean
): { start: number; close: number; to: number; keys: number } | null
