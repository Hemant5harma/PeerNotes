// Shared editor styling for PeerNotes (desktop + Android WebView).
//
// Lives inside the editor package (EditorView.theme) so both hosts get the
// Obsidian-style look automatically. Colours and fonts read host CSS variables
// with fallbacks: the Android shell sets --pn-* (see build-html.mjs), the
// desktop app exposes --text-primary / --accent / --font / ... (styles.css).
// Hosts only need to supply theming variables, not editor rules.

import { defaultHighlightStyle, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import type { TagStyle } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import type { Extension } from '@codemirror/state'
import { CALLOUT_ALIASES, CALLOUT_KINDS, type CalloutKind } from './live-preview-blocks.ts'

const fg = 'var(--pn-foreground, var(--text-primary, inherit))'
const shadow = 'var(--pn-shadow, var(--shadow, none))'
const font = 'var(--pn-font, var(--font, -apple-system, "Segoe UI", Roboto, sans-serif))'
const mono = 'var(--pn-mono, var(--mono, ui-monospace, Menlo, Consolas, monospace))'

function palette(mobile: boolean) {
  const accent = mobile ? 'var(--pn-accent, var(--accent, currentColor))' : 'var(--pn-accent, var(--accent, #0a84ff))'
  const warning = `var(--pn-warning, var(--warning, ${accent}))`
  return {
    accent,
    selection: mobile
      ? `var(--pn-selection, color-mix(in srgb, ${accent} 28%, transparent))`
      : 'var(--pn-selection, color-mix(in srgb, var(--accent, #0a84ff) 28%, transparent))',
    errorColor: mobile ? `var(--pn-danger, var(--danger, ${accent}))` : 'var(--pn-danger, var(--danger, #cf222e))',
    muted: mobile
      ? 'var(--pn-muted, var(--text-tertiary, currentColor))'
      : 'var(--pn-muted, var(--text-tertiary, #888))',
    surface: mobile
      ? 'var(--pn-surface, var(--bg-secondary, color-mix(in srgb, currentColor 12%, transparent)))'
      : 'var(--pn-surface, var(--bg-secondary, rgba(127, 127, 127, 0.12)))',
    border: mobile
      ? 'var(--pn-border, var(--border, color-mix(in srgb, currentColor 35%, transparent)))'
      : 'var(--pn-border, var(--border, rgba(127, 127, 127, 0.35)))',
    popup: mobile
      ? 'var(--pn-background, var(--bg-elevated, var(--bg-primary, Canvas)))'
      : 'var(--pn-background, var(--bg-elevated, var(--bg-primary, #fff)))',
    onAccent: mobile ? 'var(--pn-on-accent, var(--on-accent, Canvas))' : '#fff',
    success: mobile ? `var(--pn-success, var(--success, ${accent}))` : '#2da44e',
    warning: mobile ? warning : '#d29922',
    danger: mobile ? `var(--pn-danger, var(--danger, ${accent}))` : '#f85149',
    highlight: `var(--pn-warning-soft, var(--warning-soft, color-mix(in srgb, ${warning} 35%, transparent)))`
  }
}

/** Class set on the editor root for each mode (for host CSS / debugging). */
export const LIVE_ROOT_CLASS = 'peernotes-live'
export const SOURCE_ROOT_CLASS = 'peernotes-source'

/** Mode-independent chrome: no outline, selection + caret colours. */
const chromeRules = (
  mobile: boolean,
  { accent, muted, surface, border, popup, onAccent, selection } = palette(mobile)
): Parameters<typeof EditorView.theme>[0] => ({
  '&': { height: '100%', backgroundColor: 'transparent', color: fg },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { overflowY: 'auto', overflowX: 'hidden' },
  // Nothing may widen the editor: long words/URLs wrap, wide widgets scroll inside themselves.
  '.cm-content': { minWidth: '0', maxWidth: '100%' },
  '.cm-line': { overflowWrap: 'anywhere' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: fg },
  // y-codemirror.next remote carets and selections.
  '.cm-ySelectionCaret': { zIndex: '10' },
  '.cm-ySelectionInfo': {
    position: 'absolute',
    top: '-1.35em',
    left: '-1px',
    padding: '1px 6px',
    borderRadius: '4px',
    fontSize: '11px',
    fontFamily: font,
    fontStyle: 'normal',
    fontWeight: '500',
    lineHeight: '1.3',
    color: onAccent,
    whiteSpace: 'nowrap',
    pointerEvents: 'none',
    userSelect: 'none',
    zIndex: '102',
    // Shown while the person is active (.pn-label-on, see presence-labels.ts) or on caret hover.
    opacity: '0',
    transition: 'opacity 200ms ease-in-out'
  },
  '.cm-ySelectionInfo.pn-label-on, .cm-ySelectionCaret:hover > .cm-ySelectionInfo': { opacity: '1' },
  // Caret on the first visual line: flip the label below so it is not clipped.
  '.cm-ySelectionInfo.pn-label-below': { top: '1.2em' },
  '.cm-ySelection': { opacity: '1' },
  // When the user turns off remote cursors, hide them without reconfiguring yCollab.
  '&.peernotes-hide-cursors .cm-ySelectionCaret, &.peernotes-hide-cursors .cm-ySelectionLayer': {
    display: 'none !important'
  },
  '.cm-selectionBackground': { backgroundColor: `${selection} !important` },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: `${selection} !important`
  },
  '.cm-panels': { backgroundColor: surface, color: fg, borderColor: border },

  // `/` and `[[` menus.
  '.cm-tooltip.cm-tooltip-autocomplete': {
    backgroundColor: popup,
    color: fg,
    border: `1px solid ${border}`,
    borderRadius: '8px',
    boxShadow: mobile ? shadow : '0 8px 30px rgba(0, 0, 0, 0.25)',
    overflow: 'hidden',
    fontFamily: font
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: font, maxHeight: '18em', maxWidth: 'min(320px, 90vw)' },
  '.cm-tooltip-autocomplete > ul > li': {
    padding: mobile ? '12px 10px' : '4px 10px',
    lineHeight: '1.5',
    ...(mobile ? { minHeight: '48px', boxSizing: 'border-box' } : {})
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: accent, color: onAccent },
  '.cm-tooltip-autocomplete ul li[aria-selected] .cm-completionDetail': { color: 'inherit', opacity: '0.8' },
  '.cm-completionDetail': { color: muted, fontStyle: 'normal', marginLeft: '1em', float: 'right' },
  '.cm-completionIcon': { display: 'none' },
  '.cm-completionSection': { color: muted, fontSize: '0.8em', padding: '4px 10px 0' }
})

export const chromeTheme = EditorView.theme(chromeRules(true))
export const desktopChromeTheme = EditorView.theme(chromeRules(false))

/** Source mode: monospace, raw text. */
export const sourceTheme = EditorView.theme({
  '.cm-scroller': { fontFamily: mono, fontSize: '14px', lineHeight: '1.55' },
  '.cm-content': { padding: '12px 16px 40vh' }
})

/** `--co` per callout kind, for the kind itself and every alias (class = raw type). */
function calloutColors(colors: Record<CalloutKind, string>): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  for (const kind of CALLOUT_KINDS) out[`.peernotes-callout-${kind}`] = { '--co': colors[kind] }
  for (const [alias, kind] of Object.entries(CALLOUT_ALIASES))
    out[`.peernotes-callout-${alias}`] = { '--co': colors[kind] }
  return out
}

function tableChromeRules(mobile: boolean) {
  const active =
    '.peernotes-table-wrap:is(:focus-within, .peernotes-table-menu-open, .peernotes-table-resizing, .peernotes-table-dragging)'
  const show = (selector: string): Parameters<typeof EditorView.theme>[0] => ({
    [selector]: { padding: mobile ? '96px 0 0 48px' : '12px 0 0 14px' },
    [selector + ' .peernotes-table-overlay']: { display: 'block' },
    [selector + ' .peernotes-table-actions']: { display: 'flex' }
  })
  return {
    ...show(active + '[data-table-chrome]' + (mobile ? ':not(.pn-mobile-table)' : '')),
    ...(mobile
      ? {}
      : {
          '@media (hover: hover)': show(
            '.cm-content:not(:has(' + active + ')) .peernotes-table-wrap[data-table-chrome]:hover'
          )
        })
  }
}

/** Live-preview mode: proportional font, centred column, rendered markdown. */
const liveRules = (
  mobile: boolean,
  {
    accent,
    muted,
    surface,
    border,
    popup,
    onAccent,
    success,
    warning,
    danger,
    highlight,
    errorColor,
    selection
  } = palette(mobile)
): Parameters<typeof EditorView.theme>[0] => ({
  '.cm-scroller': { fontFamily: font, fontSize: '16px', lineHeight: '1.6' },
  '.cm-content': {
    flexGrow: '0',
    flexShrink: '1',
    flexBasis: 'auto',
    width: '100%',
    maxWidth: 'calc(70ch + 64px)',
    margin: '0 auto',
    padding: '20px 32px 40vh',
    boxSizing: 'border-box'
  },
  '.cm-line': { padding: '0' },

  // Headings (line classes from the scanner).
  '.peernotes-h1': { fontSize: '2em', fontWeight: '700', lineHeight: '1.3', paddingTop: '0.5em' },
  '.peernotes-h2': { fontSize: '1.6em', fontWeight: '700', lineHeight: '1.3', paddingTop: '0.45em' },
  '.peernotes-h3': { fontSize: '1.35em', fontWeight: '600', lineHeight: '1.35', paddingTop: '0.4em' },
  '.peernotes-h4': { fontSize: '1.15em', fontWeight: '600', paddingTop: '0.3em' },
  '.peernotes-h5': { fontSize: '1.05em', fontWeight: '600', paddingTop: '0.2em' },
  '.peernotes-h6': { fontSize: '1em', fontWeight: '600', color: muted, paddingTop: '0.2em' },

  // Inline marks.
  '.peernotes-strong': { fontWeight: '700' },
  '.peernotes-em': { fontStyle: 'italic' },
  '.peernotes-strike': { textDecoration: 'line-through', color: muted },
  '.peernotes-highlight': { backgroundColor: highlight, borderRadius: '2px' },
  '.peernotes-code': {
    fontFamily: mono,
    fontSize: '0.9em',
    backgroundColor: surface,
    borderRadius: '3px',
    padding: '0 2px'
  },
  '.peernotes-link': { color: accent, textDecoration: 'underline', textUnderlineOffset: '2px', cursor: 'text' },
  '.peernotes-wikilink, .peernotes-embed': { color: accent, textDecoration: 'underline', textUnderlineOffset: '2px' },
  '.peernotes-tag': {
    color: accent,
    backgroundColor: surface,
    borderRadius: '10px',
    padding: '0 6px'
  },

  '.peernotes-footnote-ref, .peernotes-callout-toggle': {
    display: 'inline-grid',
    placeItems: 'center',
    color: 'inherit',
    background: 'transparent',
    border: '0',
    padding: '0',
    font: 'inherit',
    cursor: 'pointer'
  },
  '.peernotes-footnote-ref': {
    color: accent,
    fontSize: '0.75em',
    verticalAlign: 'super',
    lineHeight: '1',
    textDecoration: 'underline'
  },
  '.peernotes-footnote-definition': { color: muted, fontSize: '0.9em' },
  '.peernotes-footnote-ref:focus-visible, .peernotes-callout-toggle:focus-visible': {
    outline: `2px solid ${accent}`,
    outlineOffset: '-2px'
  },

  // Blockquotes and callouts.
  '.peernotes-quote': { borderLeft: `3px solid ${border}`, paddingLeft: '12px', color: muted },
  '.peernotes-callout': {
    '--co': accent,
    backgroundColor: 'color-mix(in srgb, var(--co) 11%, transparent)',
    borderLeft: '3px solid var(--co)',
    padding: '0 12px',
    color: fg
  },
  // Title line: bold, in the callout colour. Body lines are plain.
  '.peernotes-callout:not(.peernotes-callout-body)': { fontWeight: '600', color: 'var(--co)', paddingTop: '4px' },
  '.peernotes-callout-body': { fontWeight: '400' },
  '.peernotes-callout-toggle': { width: '1.5em', height: '1.5em', marginInlineEnd: '0.25em' },
  '.peernotes-callout-toggle::before': { content: '"›" / ""', fontSize: '1.25em', lineHeight: '1' },
  '.peernotes-callout-toggle[aria-expanded="true"]::before': { transform: 'rotate(90deg)' },
  '.peernotes-callout-head': { display: 'inline-flex', alignItems: 'center', gap: '0.45em' },
  '.peernotes-callout-icon': { display: 'inline-block', minWidth: '1.2em', textAlign: 'center', fontWeight: '700' },
  ...calloutColors({
    note: accent,
    info: accent,
    tip: success,
    success,
    warning,
    danger,
    question: mobile ? accent : '#a371f7',
    quote: muted
  }),

  // Tasks.
  '.peernotes-task-checked': { color: muted, textDecoration: 'line-through' },
  '.peernotes-checkbox': {
    display: 'inline-block',
    width: '1.05em',
    height: '1.05em',
    boxSizing: 'border-box',
    border: `1.5px solid ${muted}`,
    borderRadius: '4px',
    verticalAlign: '-0.15em',
    marginRight: '0.45em',
    cursor: 'pointer',
    textAlign: 'center',
    fontSize: '0.8em',
    lineHeight: '1.2em',
    textDecoration: 'none',
    color: 'transparent'
  },
  '.peernotes-checkbox-checked': { backgroundColor: accent, borderColor: accent, color: onAccent },

  // Lists, rules, images.
  '.peernotes-bullet': { color: muted, display: 'inline-block', width: '1.1em', textAlign: 'center' },
  '.peernotes-hr': {
    display: 'block',
    height: '0',
    borderTop: `2px solid ${border}`,
    margin: '0.7em 0'
  },
  '.peernotes-image': { display: 'block', maxWidth: '100%', borderRadius: '4px', margin: '4px 0', cursor: 'pointer' },
  '.peernotes-img-wrap': {
    display: 'inline-block',
    position: 'relative',
    maxWidth: '100%',
    lineHeight: '0',
    verticalAlign: 'bottom'
  },
  'button.peernotes-img-wrap': { border: '0', padding: '0', background: 'transparent', color: 'inherit' },
  '.peernotes-img-wrap .peernotes-image': { margin: '0' },
  '.peernotes-img-handle': {
    position: 'absolute',
    width: '10px',
    height: '10px',
    backgroundColor: accent,
    border: mobile ? `2px solid ${popup}` : '2px solid var(--pn-background, var(--bg-elevated, #fff))',
    borderRadius: '50%',
    boxSizing: 'border-box',
    opacity: '0',
    pointerEvents: 'auto',
    touchAction: 'none',
    zIndex: '2',
    transition: 'opacity 0.15s ease'
  },
  '.peernotes-img-wrap:hover .peernotes-img-handle, .peernotes-img-wrap:focus-within .peernotes-img-handle, .peernotes-img-wrap.resizing .peernotes-img-handle':
    {
      opacity: '1'
    },
  '.peernotes-img-handle-nw': { top: '-5px', left: '-5px', cursor: 'nw-resize' },
  '.peernotes-img-handle-n': { top: '-5px', left: '50%', transform: 'translateX(-50%)', cursor: 'n-resize' },
  '.peernotes-img-handle-ne': { top: '-5px', right: '-5px', cursor: 'ne-resize' },
  '.peernotes-img-handle-e': { top: '50%', right: '-5px', transform: 'translateY(-50%)', cursor: 'e-resize' },
  '.peernotes-img-handle-se': { bottom: '-5px', right: '-5px', cursor: 'se-resize' },
  '.peernotes-img-handle-s': { bottom: '-5px', left: '50%', transform: 'translateX(-50%)', cursor: 's-resize' },
  '.peernotes-img-handle-sw': { bottom: '-5px', left: '-5px', cursor: 'sw-resize' },
  '.peernotes-img-handle-w': { top: '50%', left: '-5px', transform: 'translateY(-50%)', cursor: 'w-resize' },
  '.peernotes-attachment-placeholder-inner': {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 'inherit',
    padding: '4px 10px',
    boxSizing: 'border-box'
  },
  '.peernotes-image-blocked': {
    display: 'inline-block',
    maxWidth: '100%',
    boxSizing: 'border-box',
    padding: '1px 10px',
    border: `1px dashed ${border}`,
    borderRadius: '10px',
    color: muted,
    fontSize: '0.85em',
    backgroundColor: surface,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    verticalAlign: 'bottom'
  },

  '.peernotes-math-block': {
    display: 'block',
    maxWidth: '100%',
    overflowX: 'auto',
    textAlign: 'center'
  },
  '.peernotes-math-button': {
    background: 'transparent',
    border: '0',
    padding: '0',
    color: 'inherit',
    font: 'inherit',
    cursor: 'pointer',
    ...(mobile ? { minWidth: '48px', minHeight: '48px' } : {})
  },
  '.peernotes-math-button:focus-visible': { outline: `2px solid ${accent}`, outlineOffset: '-2px' },
  '.peernotes-math .katex-error': {
    color: `${errorColor} !important`,
    fontSize: '0.85em',
    whiteSpace: 'normal',
    overflowWrap: 'anywhere'
  },

  // Mermaid diagrams (block widget): see the change's reference/mermaid-states.html.
  '.peernotes-mermaid': {
    display: 'block',
    overflowX: 'auto',
    maxWidth: '100%',
    margin: '0.5em 0',
    padding: '8px 0',
    textAlign: 'center',
    borderRadius: '6px'
  },
  '.peernotes-mermaid-widget-clickable .peernotes-mermaid': { cursor: 'text' },
  '.peernotes-mermaid-widget-clickable .peernotes-mermaid:hover': {
    outline: `1px solid ${border}`,
    backgroundColor: surface
  },
  '.peernotes-mermaid-widget-editing .peernotes-mermaid > pre': { display: 'none' },
  '.peernotes-mermaid-graphic': { marginInline: 'auto' },
  '.peernotes-mermaid-stale .peernotes-mermaid-graphic': { opacity: '0.6' },
  '.peernotes-mermaid-edit': {
    display: 'block',
    marginInline: 'auto',
    border: '0',
    backgroundColor: surface,
    color: 'inherit',
    font: 'inherit',
    fontSize: '0.85em',
    borderRadius: '4px',
    padding: '4px 8px',
    cursor: 'pointer'
  },
  '.peernotes-mermaid-edit:focus-visible': { outline: `2px solid ${accent}`, outlineOffset: '-2px' },
  '.peernotes-mermaid-failed, .peernotes-mermaid-pending': { textAlign: 'left' },
  '.peernotes-mermaid-pending': { opacity: '0.6' },
  '.peernotes-mermaid pre': {
    margin: '0',
    padding: '6px 12px',
    backgroundColor: surface,
    borderRadius: '6px',
    fontFamily: mono,
    fontSize: '0.9em',
    whiteSpace: 'pre',
    overflowX: 'auto'
  },
  '.peernotes-mermaid-error': {
    fontSize: '0.85em',
    color: errorColor,
    marginTop: '4px'
  },

  // Inactive tables use the same vertical spacing as other editor lines.
  '.peernotes-table-wrap': {
    position: 'relative',
    overflowX: 'auto',
    boxSizing: 'border-box',
    maxWidth: '100%',
    margin: '0',
    padding: '0',
    cursor: 'text'
  },
  '.peernotes-table-selected': {
    backgroundColor: selection,
    outline: `2px solid ${accent}`,
    outlineOffset: '-2px'
  },
  '.peernotes-table': { borderCollapse: 'collapse', fontSize: '0.95em', lineHeight: '1.45' },
  '.peernotes-table-full': { width: '100%' },
  '.peernotes-table-overlay': { display: 'none', position: 'absolute', left: '0', top: '0', width: '0', height: '0' },
  ...tableChromeRules(mobile),
  '.peernotes-col-resize, .peernotes-col-handle, .peernotes-row-handle': {
    appearance: 'none',
    position: 'absolute',
    padding: '0',
    border: '0',
    touchAction: 'none',
    zIndex: '2'
  },
  '.peernotes-col-resize': { cursor: 'col-resize', borderRadius: '2px', backgroundColor: 'transparent' },
  '.peernotes-col-resize:focus-visible, .peernotes-col-handle:focus-visible, .peernotes-row-handle:focus-visible, .peernotes-table-action:focus-visible':
    { outline: `2px solid ${accent}`, outlineOffset: '-2px' },
  '.peernotes-col-resize:hover, .peernotes-table-resizing .peernotes-col-resize:active': {
    backgroundColor: `color-mix(in srgb, ${accent} 45%, transparent)`
  },
  '.peernotes-table-resizing, .peernotes-table-resizing *': { cursor: 'col-resize !important', userSelect: 'none' },
  '.peernotes-col-handle, .peernotes-row-handle': {
    borderRadius: '4px',
    cursor: 'grab',
    backgroundColor: border
  },
  '.peernotes-col-handle:hover, .peernotes-row-handle:hover': { backgroundColor: accent },
  '.peernotes-table-dragging, .peernotes-table-dragging *': { cursor: 'grabbing !important', userSelect: 'none' },
  '.peernotes-table-drop': {
    position: 'absolute',
    pointerEvents: 'none',
    zIndex: '1',
    borderRadius: '2px',
    backgroundColor: `color-mix(in srgb, ${accent} 18%, transparent)`,
    outline: `2px solid ${accent}`
  },
  '.peernotes-table-menu': {
    position: 'fixed',
    zIndex: '1000',
    minWidth: '200px',
    maxHeight: 'calc(100dvh - 8px)',
    overflowY: 'auto',
    boxSizing: 'border-box',
    padding: '4px',
    borderRadius: '8px',
    backgroundColor: popup,
    color: fg,
    border: `1px solid ${border}`,
    boxShadow: mobile ? shadow : '0 6px 24px rgba(0, 0, 0, 0.18)',
    fontFamily: font,
    fontSize: '0.9em'
  },
  '.peernotes-table-menu-item': {
    display: 'block',
    width: '100%',
    textAlign: 'left',
    padding: '6px 10px',
    border: '0',
    borderRadius: '4px',
    backgroundColor: 'transparent',
    color: 'inherit',
    font: 'inherit',
    cursor: 'pointer'
  },
  '.peernotes-table-menu-item:hover, .peernotes-table-menu-item:focus': { backgroundColor: surface, outline: 'none' },
  '.peernotes-table-menu-item.danger': { color: errorColor },
  '.peernotes-table-menu hr': { border: '0', borderTop: `1px solid ${border}`, margin: '4px 0' },
  '.peernotes-table th, .peernotes-table td': {
    border: `1px solid ${border}`,
    padding: '5px 12px',
    height: '2em',
    minWidth: '3em',
    maxWidth: '24ch',
    textAlign: 'left',
    verticalAlign: 'top',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word'
  },
  '.peernotes-table th': { fontWeight: '600' },
  '.peernotes-table th:not(.pn-find-match)': { backgroundColor: surface },
  '.peernotes-table th:focus, .peernotes-table td:focus': { outline: `2px solid ${accent}`, outlineOffset: '-2px' },
  '.peernotes-table-actions': { display: 'none', gap: '6px', flexWrap: 'wrap', marginTop: '4px' },
  '.peernotes-cell-handle': { touchAction: 'none' },
  '.peernotes-table-action': {
    font: 'inherit',
    fontSize: '0.8em',
    padding: '2px 8px',
    borderRadius: '4px',
    cursor: 'pointer',
    border: `1px solid ${border}`,
    backgroundColor: surface,
    color: 'inherit'
  },
  '.peernotes-table code': {
    fontFamily: mono,
    fontSize: '0.9em',
    backgroundColor: surface,
    borderRadius: '3px',
    padding: '0 2px'
  },
  '.peernotes-table a': { color: accent },
  '.peernotes-table mark:not(.pn-find-match)': { backgroundColor: highlight, color: 'inherit' },
  '.peernotes-table .peernotes-wikilink': { color: accent, textDecoration: 'underline' },
  '.peernotes-properties': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
    margin: '4px 0 8px',
    padding: '2px 12px',
    border: `1px solid ${border}`,
    borderRadius: '999px',
    backgroundColor: surface,
    color: muted,
    fontSize: '0.85em',
    cursor: 'pointer',
    userSelect: 'none'
  },
  '.peernotes-properties-count': {
    minWidth: '1.4em',
    textAlign: 'center',
    borderRadius: '999px',
    backgroundColor: border,
    color: fg,
    fontSize: '0.9em'
  },
  // Setext underline (`===` / `---`) collapses off-selection.
  '.peernotes-setext-underline': {
    fontSize: '1px',
    lineHeight: '2px',
    height: '2px',
    overflow: 'hidden',
    padding: '0'
  },

  // Fenced code blocks.
  '.peernotes-codeblock': {
    fontFamily: mono,
    fontSize: '0.9em',
    backgroundColor: surface,
    padding: '0 12px'
  },
  '.peernotes-codeblock-first': { borderTopLeftRadius: '6px', borderTopRightRadius: '6px', paddingTop: '6px' },
  '.peernotes-codeblock-last': {
    borderBottomLeftRadius: '6px',
    borderBottomRightRadius: '6px',
    paddingBottom: '6px'
  },
  // A collapsed fence line: fixed, tidy height regardless of font size.
  '.peernotes-codefence': {
    fontSize: '1px',
    lineHeight: '8px',
    height: '8px',
    overflow: 'hidden',
    paddingTop: '0',
    paddingBottom: '0'
  },
  '.peernotes-codeblock .cm-widgetBuffer': { display: 'none' },
  '@media (pointer: coarse)': {
    '.peernotes-img-handle': { width: '28px', height: '28px', pointerEvents: 'none' },
    '.peernotes-img-wrap.resizing .peernotes-img-handle': { pointerEvents: 'auto', opacity: '1' },
    '.peernotes-img-handle-nw': { top: '-14px', left: '-14px' },
    '.peernotes-img-handle-n': { top: '-14px' },
    '.peernotes-img-handle-ne': { top: '-14px', right: '-14px' },
    '.peernotes-img-handle-e': { right: '-14px' },
    '.peernotes-img-handle-se': { bottom: '-14px', right: '-14px' },
    '.peernotes-img-handle-s': { bottom: '-14px' },
    '.peernotes-img-handle-sw': { bottom: '-14px', left: '-14px' },
    '.peernotes-img-handle-w': { left: '-14px' }
  }
})

export const liveTheme = EditorView.theme(liveRules(true))
export const desktopLiveTheme = EditorView.theme(liveRules(false))

/**
 * defaultHighlightStyle minus its underlines (headings/links would otherwise
 * be underlined, and a parent's text-decoration cannot be cancelled by CSS on
 * a child). Strikethrough keeps its line-through.
 */
const liveHighlightStyle = HighlightStyle.define(
  defaultHighlightStyle.specs.map((spec: TagStyle) => {
    if (!spec.textDecoration || spec.textDecoration === 'line-through') return spec
    const { textDecoration, ...rest } = spec
    void textDecoration
    return rest as TagStyle
  })
)

/** Syntax colouring for live mode (no underlines). */
export const liveHighlighting: Extension = syntaxHighlighting(liveHighlightStyle)
/** Syntax colouring for source mode. */
export const sourceHighlighting: Extension = syntaxHighlighting(defaultHighlightStyle, { fallback: true })

/** Everything source mode needs: theme, root class, colouring. */
export function sourceModeExtensions(mobile: boolean): Extension {
  return [
    mobile ? chromeTheme : desktopChromeTheme,
    sourceTheme,
    EditorView.editorAttributes.of({ class: SOURCE_ROOT_CLASS }),
    sourceHighlighting
  ]
}
