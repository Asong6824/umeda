import { HighlightStyle } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

const TEXT_FONT = 'var(--font-text, var(--app-font-ui, var(--app-font-ui-default, -apple-system, BlinkMacSystemFont, sans-serif)))';
const MONO_FONT = 'var(--font-mono, var(--app-font-code, var(--app-font-code-default, ui-monospace, monospace)))';

/**
 * Shared neutral Markdown highlight style driven by CSS semantic tokens so
 * Light, Dark, Desktop Umeda, and Mobile WebView themes all stay consistent.
 */
export const kosMarkdownHighlightStyle = HighlightStyle.define([
  {
    tag: [t.heading, t.heading1, t.heading2, t.heading3, t.heading4, t.heading5, t.heading6],
    color: 'var(--w-text, var(--text-primary))',
    fontWeight: '600',
  },
  { tag: t.quote, color: 'var(--w-text-2, var(--text-secondary))' },
  { tag: t.monospace, fontFamily: MONO_FONT, color: 'var(--w-cat-brown, var(--text-primary))' },
  { tag: [t.link, t.url], color: 'var(--w-cat-blue, var(--msg-link))', textDecoration: 'underline' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: '600' },
  { tag: t.strikethrough, textDecoration: 'line-through', color: 'var(--w-muted, var(--text-secondary))' },
  { tag: [t.comment, t.meta], color: 'var(--w-muted, var(--text-secondary))' },
]);

/**
 * Base CodeMirror 6 theme for embedded KOS Markdown editing (`LiveMarkdownEditor`).
 * Mirrors Desktop's quiet editorial Markdown chrome: no outer focus ring,
 * quiet translucent active-line wash, clean inline links/wikilinks, and interactive tables.
 */
export function createKosMarkdownEditorTheme(isDark: boolean, compact = false) {
  const text = 'var(--w-text, var(--text-primary))';
  const muted = 'var(--w-muted, var(--text-secondary))';
  const line = 'var(--w-line, var(--border-default))';
  const accent = 'var(--w-accent, var(--accent-emphasis))';
  const link = 'var(--w-cat-blue, var(--msg-link))';
  const subpanel = 'var(--w-subpanel, var(--surface-elevated-soft))';

  return EditorView.theme(
    {
      '&': {
        fontSize: compact ? '14px' : '15px',
        backgroundColor: 'transparent',
        color: text,
        height: 'auto',
      },
      '&.cm-focused': {
        outline: 'none',
      },
      '.cm-scroller': {
        overflow: 'visible',
        lineHeight: '1.68',
        fontFamily: TEXT_FONT,
      },
      '.cm-content': {
        fontFamily: TEXT_FONT,
        lineHeight: '1.68',
        padding: '0',
        margin: '0',
        minHeight: compact ? '76px' : '200px',
        caretColor: accent,
      },
      '.cm-placeholder': {
        color: 'var(--w-placeholder, var(--text-placeholder))',
      },
      '.cm-line': {
        padding: '2px 0',
        fontFamily: TEXT_FONT,
        lineHeight: '1.68',
      },
      '.cm-md-active-line:not(.cm-md-quote-line):not(.cm-md-fence-line)': {
        backgroundColor: 'color-mix(in srgb, var(--w-subpanel, var(--surface-hover-soft)) 60%, transparent)',
        borderRadius: '8px',
        paddingLeft: '6px',
        paddingRight: '6px',
        marginLeft: '-6px',
        marginRight: '-6px',
      },
      '.cm-cursor, .cm-dropCursor': {
        borderLeftColor: accent,
        borderLeftWidth: '2px',
      },
      '.cm-selectionBackground, ::selection': {
        background: 'var(--text-selection-bg, color-mix(in srgb, var(--w-cat-blue, #4A6586) 22%, transparent)) !important',
      },
      '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
        background: 'var(--text-selection-bg, color-mix(in srgb, var(--w-cat-blue, #4A6586) 22%, transparent))',
      },
      '.cm-activeLine, .cm-activeLineGutter': {
        background: 'transparent',
      },
      '.cm-md-syntax-marker': {
        fontFamily: MONO_FONT,
        fontWeight: '600',
        color: accent,
        marginRight: '1px',
      },
      '.cm-md-inline-code': {
        fontFamily: MONO_FONT,
        fontSize: '0.88em',
        padding: '1px 5px',
        borderRadius: '4px',
        backgroundColor: subpanel,
        color: 'var(--w-cat-brown, var(--text-primary))',
      },
      '.cm-md-strikethrough': {
        textDecoration: 'line-through',
        color: muted,
      },
      '.cm-md-heading-line': {
        color: text,
        fontWeight: '600',
        letterSpacing: '-0.015em',
        paddingTop: '0.55em',
        paddingBottom: '0.15em',
      },
      '.cm-md-heading-1': { fontSize: compact ? '1.3em' : '1.5em', lineHeight: '1.28' },
      '.cm-md-heading-2': { fontSize: compact ? '1.16em' : '1.28em', lineHeight: '1.32' },
      '.cm-md-heading-3': { fontSize: '1.08em', lineHeight: '1.38' },
      '.cm-md-heading-4, .cm-md-heading-5, .cm-md-heading-6': {
        fontSize: '1em',
        lineHeight: '1.45',
      },
      '.cm-md-quote-line': {
        color: 'var(--w-text-2, var(--text-secondary))',
        borderLeft: `2px solid ${accent}`,
        backgroundColor: `color-mix(in srgb, ${subpanel} 72%, var(--w-surface, transparent))`,
        padding: '4px 12px',
        borderRadius: '0 8px 8px 0',
      },
      '.cm-md-callout-line': {
        borderLeft: `2px solid ${link}`,
      },
      '.cm-md-list-line': {
        paddingLeft: '2px',
      },
      '.cm-md-task-done': {
        color: muted,
        textDecoration: 'line-through',
      },
      '.cm-md-marker': {
        color: muted,
      },
      '.cm-md-marker-bullet': {
        display: 'inline-block',
        minWidth: '1.3em',
        color: accent,
        fontWeight: '600',
        textAlign: 'center',
      },
      '.cm-md-marker-ordered': {
        display: 'inline-block',
        minWidth: '1.6em',
        paddingRight: '0.25em',
        textAlign: 'right',
      },
      '.cm-md-marker-checked, .cm-md-marker-unchecked': {
        display: 'inline-block',
        minWidth: '1.35em',
        cursor: 'pointer',
      },
      '.cm-md-marker-checked': {
        color: 'var(--w-cat-moss, var(--status-success))',
      },
      '.cm-md-marker-unchecked': {
        color: muted,
      },
      '.cm-md-wikilink-icon': {
        display: 'inline-flex',
        alignItems: 'center',
        color: link,
        verticalAlign: '-2px',
        marginRight: '3px',
      },
      '.cm-md-wikilink-icon-unresolved': {
        color: muted,
      },
      '.cm-md-wikilink': {
        color: link,
        fontWeight: '500',
        textDecoration: 'underline',
        textUnderlineOffset: '3px',
        textDecorationThickness: '1px',
        textDecorationColor: `color-mix(in srgb, ${link} 38%, transparent)`,
        cursor: 'pointer',
      },
      '.cm-md-wikilink-unresolved': {
        color: muted,
        textDecorationStyle: 'dashed',
      },
      '.cm-md-extlink': {
        color: link,
        textDecoration: 'underline',
        textUnderlineOffset: '3px',
        textDecorationThickness: '1px',
        textDecorationColor: `color-mix(in srgb, ${link} 38%, transparent)`,
        cursor: 'pointer',
      },
      '.cm-md-horizontal-rule': {
        display: 'block',
        boxSizing: 'content-box',
        height: '1px',
        padding: '0.7em 0',
        backgroundClip: 'content-box',
        backgroundColor: line,
      },
      '.cm-md-fence-line': {
        color: muted,
        fontFamily: MONO_FONT,
        fontSize: '0.88em',
        lineHeight: '1.65',
        backgroundColor: subpanel,
        paddingLeft: '14px',
        paddingRight: '14px',
      },
      '.cm-md-fence-body': {
        color: text,
      },
      '.cm-md-fence-first': {
        paddingTop: '8px',
        borderTop: '0.5em solid transparent',
        backgroundClip: 'padding-box',
        borderTopLeftRadius: '8px calc(8px + 0.5em)',
        borderTopRightRadius: '8px calc(8px + 0.5em)',
      },
      '.cm-md-fence-last': {
        paddingBottom: '8px',
        borderBottom: '0.5em solid transparent',
        backgroundClip: 'padding-box',
        borderBottomLeftRadius: '8px calc(8px + 0.5em)',
        borderBottomRightRadius: '8px calc(8px + 0.5em)',
      },
      '.cm-md-table-widget': {
        overflow: 'visible',
        padding: '0.55em 0',
        position: 'relative',
      },
      '.cm-md-table-controls': {
        position: 'absolute',
        inset: '0',
        pointerEvents: 'none',
        zIndex: '3',
      },
      '.cm-md-table-menu': {
        position: 'absolute',
        display: 'none',
        width: '164px',
        padding: '6px',
        borderRadius: '12px',
        border: `1px solid ${line}`,
        backgroundColor: 'var(--w-surface, var(--surface-elevated))',
        zIndex: '4',
        pointerEvents: 'auto',
        boxShadow: 'var(--w-shadow, var(--shadow-menu))',
      },
      '.cm-md-table-widget[data-open-menu="context"] .cm-md-table-menu': {
        display: 'block',
      },
      '.cm-md-table-menu-separator': {
        height: '1px',
        margin: '5px 4px',
        backgroundColor: line,
      },
      '.cm-md-table-menu-item': {
        display: 'block',
        width: '100%',
        border: '0',
        borderRadius: '9999px',
        backgroundColor: 'transparent',
        color: text,
        cursor: 'pointer',
        font: 'inherit',
        fontSize: '13px',
        lineHeight: '1.35',
        padding: '7px 10px',
        textAlign: 'left',
      },
      '.cm-md-table-menu-item:hover': {
        backgroundColor: 'var(--w-hover, var(--surface-hover))',
      },
      '.cm-md-table-menu-item:disabled': {
        color: muted,
        opacity: '0.5',
        cursor: 'default',
      },
      '.cm-md-table-widget table': {
        minWidth: '100%',
        borderCollapse: 'collapse',
        tableLayout: 'fixed',
        fontSize: '0.92em',
        lineHeight: '1.5',
      },
      '.cm-md-table-widget th, .cm-md-table-widget td': {
        border: `1px solid ${line}`,
        padding: '7px 10px',
        textAlign: 'left',
        verticalAlign: 'top',
        wordBreak: 'break-word',
        overflowWrap: 'anywhere',
        outline: 'none',
      },
      '.cm-md-table-widget th': {
        fontWeight: '500',
        backgroundColor: subpanel,
        position: 'relative',
      },
      '.cm-md-table-resize-handle': {
        position: 'absolute',
        top: '0',
        right: '-3px',
        width: '6px',
        height: '100%',
        cursor: 'col-resize',
        userSelect: 'none',
        zIndex: '1',
      },
      '.cm-md-table-resize-handle:hover': {
        backgroundColor: line,
      },
      '.cm-md-table-widget td:focus, .cm-md-table-widget th:focus': {
        boxShadow: `inset 0 0 0 1px ${muted}`,
      },
    },
    { dark: isDark },
  );
}
