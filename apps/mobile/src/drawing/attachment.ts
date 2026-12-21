export const DRAWING_NAME = 'PeerNotes drawing.png'

export type DrawingTarget = { hash: string; anchor: string }
const hashPattern = /^[a-f0-9]{64}$/

export function readTarget(value: unknown): DrawingTarget | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { hash, anchor } = value as Partial<DrawingTarget>
  if (typeof hash === 'string' && hashPattern.test(hash) && typeof anchor === 'string' && anchor.length <= 1024) {
    return { hash, anchor }
  }
}

export function sameDrawingTarget(a?: DrawingTarget, b?: DrawingTarget) {
  return a?.hash === b?.hash && a?.anchor === b?.anchor
}
