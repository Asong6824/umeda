import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Compartment, EditorSelection, EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap, placeholder as cmPlaceholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { syntaxHighlighting } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import type { VaultSummary } from '@umeda/device-link';
import { displayTitle, parseWikilinkTarget, resolveReference } from '../documents';
import { CARD_KIND_LABEL, cardsFromFiles, isWhiteboard } from '../cards/model';
import { mentionLink } from '../cards/links';
import { t } from '../messages';
import { docSearchRangesField } from '../editor/docSearchRanges';
import {
  markdownFormattingKeymap,
  markdownLivePreviewConfigFacet,
  markdownLivePreviewPlugin,
  markdownMouseSelection,
  stripWikiBrackets,
  toggleMarkdownStrong,
  type MarkdownLivePreviewLinkHover,
} from '../editor/markdownLivePreview';
import { markdownTableDecorationField } from '../editor/markdownTableLivePreview';
import { createKosMarkdownEditorTheme, kosMarkdownHighlightStyle } from '../editor/markdownTheme';

export { stripWikiBrackets };

type MentionMatch = {
  from: number;
  to: number;
  query: string;
  x: number;
  y: number;
};

type MentionOption = {
  file: VaultSummary;
  title: string;
  kindLabel: string;
};

function detectLineMention(
  lineText: string,
  lineFrom: number,
  cursorInLine: number,
): { from: number; to: number; query: string } | null {
  const before = lineText.slice(0, cursorInLine);
  const wiki = /\[\[([^[\]]{0,60})$/.exec(before);
  if (wiki) {
    return {
      from: lineFrom + cursorInLine - wiki[0].length,
      to: lineFrom + cursorInLine,
      query: wiki[1],
    };
  }
  const at = /(^|\s)@([^\s@[\]]{0,40})$/.exec(before);
  if (at) {
    return {
      from: lineFrom + cursorInLine - at[2].length - 1,
      to: lineFrom + cursorInLine,
      query: at[2],
    };
  }
  return null;
}

function readIsDarkTheme(): boolean {
  if (typeof document === 'undefined') return false;
  const root = document.documentElement;
  if (root.dataset.theme === 'dark') return true;
  if (root.dataset.theme === 'light') return false;
  return root.classList.contains('dark');
}

export function LiveMarkdownEditor({
  value,
  onValueChange,
  files,
  currentPath = '',
  onOpenLink,
  placeholder,
  disabled = false,
  autoFocus = false,
  compact = false,
  onKeyDown,
  ariaLabel,
}: {
  value: string;
  onValueChange(next: string): void;
  files: () => VaultSummary[];
  currentPath?: string;
  onOpenLink?(ref: string, alias?: string): void;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  compact?: boolean;
  onKeyDown?(event: KeyboardEvent<HTMLElement>): void;
  ariaLabel?: string;
}) {
  const [isDark, setIsDark] = useState(readIsDarkTheme);
  const [mention, setMention] = useState<MentionMatch | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [hoverPreview, setHoverPreview] = useState<{
    label: string;
    target?: VaultSummary;
    x: number;
    y: number;
  } | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const editorHostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const applyingExternalRef = useRef(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const latestValueRef = useRef(value);
  latestValueRef.current = value;
  const onValueChangeRef = useRef(onValueChange);
  onValueChangeRef.current = onValueChange;
  const onOpenLinkRef = useRef(onOpenLink);
  onOpenLinkRef.current = onOpenLink;
  const filesRef = useRef(files);
  filesRef.current = files;
  const currentPathRef = useRef(currentPath);
  currentPathRef.current = currentPath;

  const editableCompartment = useRef(new Compartment()).current;
  const themeCompartment = useRef(new Compartment()).current;
  const configCompartment = useRef(new Compartment()).current;

  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const root = document.documentElement;
    const sync = () => setIsDark(readIsDarkTheme());
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    return () => observer.disconnect();
  }, []);

  const allFiles = files();
  const resolveLink = useCallback(
    (ref: string) => resolveReference(ref, currentPath, allFiles),
    [allFiles, currentPath],
  );
  const resolveLinkRef = useRef(resolveLink);
  resolveLinkRef.current = resolveLink;
  // Key wikilink resolution by stable path/title/alias identity so autosave snapshot refreshes
  // (which allocate a new `files` array with updated revision/mtime) never force a CodeMirror reconfigure.
  const fileIndexKey = useMemo(
    () =>
      allFiles
        .filter((f) => !f.deleted)
        .map((f) => `${f.path}\0${displayTitle(f)}\0${(f.aliases ?? []).join('\x1f')}`)
        .join('\n'),
    [allFiles],
  );

  const handleHoverLink = useCallback((info: MarkdownLivePreviewLinkHover) => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => {
      const target = resolveLinkRef.current(info.ref);
      const parsed = parseWikilinkTarget(info.ref);
      const label = stripWikiBrackets(parsed.path || info.ref, info.alias);
      setHoverPreview({
        label: target ? displayTitle(target) : label,
        target,
        x: Math.max(
          12,
          Math.min(
            (typeof window !== 'undefined' ? window.innerWidth : 900) - 292,
            info.rect.left,
          ),
        ),
        y: Math.min(
          (typeof window !== 'undefined' ? window.innerHeight : 700) - 140,
          info.rect.bottom + 8,
        ),
      });
    }, 240);
  }, []);

  const handleLeaveLink = useCallback(() => {
    clearTimeout(hoverTimer.current);
    setHoverPreview(null);
  }, []);

  const mentionOptions = useMemo<MentionOption[]>(() => {
    if (!mention) return [];
    const term = mention.query.trim().toLocaleLowerCase();
    const list: MentionOption[] = [];
    for (const card of cardsFromFiles(allFiles)) {
      if (card.file.path === currentPath) continue;
      if (
        term &&
        !`${card.title} ${card.file.path} ${(card.file.aliases ?? []).join(' ')}`
          .toLocaleLowerCase()
          .includes(term)
      ) {
        continue;
      }
      list.push({ file: card.file, title: card.title, kindLabel: t(CARD_KIND_LABEL[card.kind]) });
    }
    for (const file of allFiles) {
      if (file.deleted || !isWhiteboard(file) || file.path === currentPath) continue;
      const title = displayTitle(file);
      if (term && !`${title} ${file.path}`.toLocaleLowerCase().includes(term)) continue;
      list.push({ file, title, kindLabel: t('whiteboards') });
    }
    return list.slice(0, 8);
  }, [allFiles, currentPath, mention]);

  const mentionRef = useRef<MentionMatch | null>(null);
  mentionRef.current = mention;
  const mentionOptionsRef = useRef<MentionOption[]>([]);
  mentionOptionsRef.current = mentionOptions;
  const mentionIdxRef = useRef(0);
  mentionIdxRef.current = mentionIdx;

  const pickMention = useCallback((file: VaultSummary) => {
    const view = viewRef.current;
    const active = mentionRef.current;
    if (!view || !active) return;
    const inserted = mentionLink(file);
    const nextPos = active.from + inserted.length;
    view.dispatch({
      changes: { from: active.from, to: active.to, insert: inserted },
      selection: EditorSelection.cursor(nextPos),
      userEvent: 'input',
    });
    setMention(null);
    setMentionIdx(0);
    view.focus();
  }, []);
  const pickMentionRef = useRef(pickMention);
  pickMentionRef.current = pickMention;

  const livePreviewConfig = useMemo(
    () => ({
      onOpenLink: (ref: string, alias?: string) => onOpenLinkRef.current?.(ref, alias),
      isWikilinkResolved: (ref: string) => Boolean(resolveLinkRef.current(ref)),
      onHoverLink: handleHoverLink,
      onLeaveLink: handleLeaveLink,
    }),
    // Re-create config identity only when resolvable link targets actually change,
    // never on routine autosave snapshot updates.
    [fileIndexKey, currentPath, handleHoverLink, handleLeaveLink],
  );

  useEffect(() => {
    const host = editorHostRef.current;
    if (!host) return;

    const updateMentionFromView = (view: EditorView) => {
      if (!view.hasFocus || !view.state.facet(EditorView.editable)) {
        setMention(null);
        return;
      }
      const sel = view.state.selection.main;
      if (!sel.empty) {
        setMention(null);
        return;
      }
      const line = view.state.doc.lineAt(sel.head);
      const found = detectLineMention(line.text, line.from, sel.head - line.from);
      if (!found) {
        setMention(null);
        return;
      }
      const rootRect = rootRef.current?.getBoundingClientRect();
      let coords: { left: number; bottom: number } | null = null;
      try {
        coords = view.coordsAtPos(sel.head);
      } catch {
        coords = null;
      }
      const x =
        coords && rootRect ? Math.max(0, Math.min(rootRect.width - 240, coords.left - rootRect.left)) : 10;
      const y = coords && rootRect ? Math.max(24, coords.bottom - rootRect.top + 6) : 34;
      setMention((prev) => {
        if (!prev || prev.query !== found.query) setMentionIdx(0);
        return { ...found, x, y };
      });
    };

    const mentionKeymap = Prec.highest(
      keymap.of([
        {
          key: 'ArrowDown',
          run: () => {
            const opts = mentionOptionsRef.current;
            if (!mentionRef.current || opts.length === 0) return false;
            setMentionIdx((i) => (i + 1) % opts.length);
            return true;
          },
        },
        {
          key: 'ArrowUp',
          run: () => {
            const opts = mentionOptionsRef.current;
            if (!mentionRef.current || opts.length === 0) return false;
            setMentionIdx((i) => (i - 1 + opts.length) % opts.length);
            return true;
          },
        },
        {
          key: 'Enter',
          run: () => {
            const opts = mentionOptionsRef.current;
            if (!mentionRef.current || opts.length === 0) return false;
            pickMentionRef.current(opts[mentionIdxRef.current % opts.length].file);
            return true;
          },
        },
        {
          key: 'Tab',
          run: () => {
            const opts = mentionOptionsRef.current;
            if (!mentionRef.current || opts.length === 0) return false;
            pickMentionRef.current(opts[mentionIdxRef.current % opts.length].file);
            return true;
          },
        },
        {
          key: 'Escape',
          run: () => {
            if (!mentionRef.current) return false;
            setMention(null);
            return true;
          },
        },
      ]),
    );

    const state = EditorState.create({
      doc: latestValueRef.current,
      extensions: [
        history(),
        mentionKeymap,
        markdownFormattingKeymap,
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
        EditorView.lineWrapping,
        markdown({ base: markdownLanguage }),
        syntaxHighlighting(kosMarkdownHighlightStyle),
        docSearchRangesField,
        markdownTableDecorationField,
        configCompartment.of(markdownLivePreviewConfigFacet.of(livePreviewConfig)),
        markdownLivePreviewPlugin,
        markdownMouseSelection,
        cmPlaceholder(placeholder ?? '开始写作，输入 [[ 插入双向链接…'),
        EditorView.contentAttributes.of({
          'aria-label': ariaLabel ?? t('content'),
        }),
        themeCompartment.of(createKosMarkdownEditorTheme(isDark, compact)),
        editableCompartment.of([
          EditorView.editable.of(!disabled),
          EditorState.readOnly.of(disabled),
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !applyingExternalRef.current) {
            onValueChangeRef.current(update.state.doc.toString());
          }
          if (update.docChanged || update.selectionSet || update.focusChanged) {
            updateMentionFromView(update.view);
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    if (autoFocus && !disabled) {
      view.focus();
      const end = view.state.doc.length;
      view.dispatch({ selection: EditorSelection.cursor(end) });
    }

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [ariaLabel, autoFocus, compact, configCompartment, editableCompartment, placeholder, themeCompartment]);

  // Keep external `value` updates (e.g. draft restore or reset) in sync without remounting.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || view.composing) return;
    const normalized = value.includes('\r') ? value.replace(/\r\n/g, '\n') : value;
    const current = view.state.doc.toString();
    if (current === normalized) return;
    applyingExternalRef.current = true;
    try {
      const sel = view.state.selection.main;
      const anchor = Math.min(sel.anchor, normalized.length);
      const head = Math.min(sel.head, normalized.length);
      view.dispatch({
        changes: { from: 0, to: current.length, insert: normalized },
        selection: EditorSelection.range(anchor, head),
      });
    } finally {
      applyingExternalRef.current = false;
    }
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: editableCompartment.reconfigure([
        EditorView.editable.of(!disabled),
        EditorState.readOnly.of(disabled),
      ]),
    });
  }, [disabled, editableCompartment]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartment.reconfigure(createKosMarkdownEditorTheme(isDark, compact)),
    });
  }, [isDark, compact, themeCompartment]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: configCompartment.reconfigure(markdownLivePreviewConfigFacet.of(livePreviewConfig)),
    });
  }, [livePreviewConfig, configCompartment]);

  const applySnippet = (
    kind: 'heading' | 'bold' | 'wikilink' | 'checkbox' | 'code' | 'quote' | 'dismiss',
  ) => {
    const view = viewRef.current;
    if (!view) return;
    if (kind === 'dismiss') {
      view.contentDOM.blur();
      setMention(null);
      return;
    }
    if (disabled) return;
    view.focus();
    const sel = view.state.selection.main;
    const line = view.state.doc.lineAt(sel.from);

    if (kind === 'bold') {
      toggleMarkdownStrong(view);
      return;
    }
    if (kind === 'wikilink') {
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: '[[' },
        selection: EditorSelection.cursor(sel.from + 2),
        userEvent: 'input',
      });
      return;
    }
    if (kind === 'code') {
      if (!sel.empty) {
        const selected = view.state.doc.sliceString(sel.from, sel.to);
        view.dispatch({
          changes: { from: sel.from, to: sel.to, insert: `\`${selected}\`` },
          selection: EditorSelection.range(sel.from + 1, sel.to + 1),
          userEvent: 'input',
        });
      } else {
        view.dispatch({
          changes: { from: sel.from, to: sel.to, insert: '`code`' },
          selection: EditorSelection.range(sel.from + 1, sel.from + 5),
          userEvent: 'input',
        });
      }
      return;
    }

    const prefix = kind === 'heading' ? '### ' : kind === 'checkbox' ? '- [ ] ' : '> ';
    if (line.text.startsWith(prefix)) {
      view.dispatch({
        changes: { from: line.from, to: line.from + prefix.length, insert: '' },
        userEvent: 'input',
      });
    } else {
      view.dispatch({
        changes: { from: line.from, to: line.from, insert: prefix },
        selection: EditorSelection.cursor(sel.head + prefix.length),
        userEvent: 'input',
      });
    }
  };

  return (
    <div
      ref={rootRef}
      className={`live-md-editor${compact ? ' is-compact' : ''}`}
      role="region"
      aria-label={ariaLabel ?? t('content')}
      onKeyDown={onKeyDown}
    >
      <div ref={editorHostRef} className="live-md-cm-host" />

      {mention && mentionOptions.length > 0 && (
        <div
          className="live-md-mentions"
          role="listbox"
          style={{ left: mention.x, top: mention.y }}
        >
          {mentionOptions.map((item, i) => (
            <button
              key={item.file.path}
              type="button"
              role="option"
              aria-selected={i === mentionIdx % mentionOptions.length}
              onPointerDown={(event) => {
                event.preventDefault();
                pickMention(item.file);
              }}
            >
              <span className="live-md-mention-title">{item.title}</span>
              <span className="live-md-mention-kind">{item.kindLabel}</span>
            </button>
          ))}
        </div>
      )}

      {hoverPreview && (
        <div
          className="kos-link-hover-card"
          role="tooltip"
          style={{ left: hoverPreview.x, top: hoverPreview.y }}
        >
          <strong>{hoverPreview.label}</strong>
          {hoverPreview.target ? (
            <p>
              {hoverPreview.target.excerpt
                .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, p: string, a?: string) =>
                  stripWikiBrackets(p, a),
                )
                .replace(/[#*_>`]/g, '')
                .trim()
                .slice(0, 140) || hoverPreview.target.path}
            </p>
          ) : (
            <p>{t('linkUnresolvedHint')}</p>
          )}
        </div>
      )}

      {/* Touch / mobile single-hand Markdown accessory bar */}
      {!compact && !disabled && (
        <div className="live-md-mobile-bar" role="toolbar" aria-label="Markdown 快捷格式">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applySnippet('heading')}
          >
            H
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applySnippet('bold')}
          >
            <strong>B</strong>
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applySnippet('wikilink')}
          >
            双链
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applySnippet('checkbox')}
          >
            ☑
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applySnippet('code')}
          >
            &lt;/&gt;
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applySnippet('quote')}
          >
            引用
          </button>
          <button
            type="button"
            className="live-md-mobile-dismiss"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applySnippet('dismiss')}
          >
            ⌄
          </button>
        </div>
      )}
    </div>
  );
}
