import {
  EditorSelection,
  Facet,
  Prec,
  RangeSetBuilder,
  type EditorState,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  keymap,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { redo, undo } from '@codemirror/commands';

import type { DocSearchHiddenRange } from './docSearchRanges';
import { computeFenceLineRoles, type FenceLineRole } from './markdownFenceLines';
import {
  clamp,
  findMarkdownTableAtLine,
  runHistoryCommandPreservingScroll,
  type MarkdownTableBlock,
} from './markdownTableLivePreview';

export interface MarkdownLivePreviewLinkHover {
  ref: string;
  alias?: string;
  rect: DOMRect;
}

export interface MarkdownLivePreviewConfig {
  /** Called when the user clicks a rendered wikilink or external link (without Alt/Option). */
  onOpenLink?: (ref: string, alias?: string) => void;
  /** Optional resolver predicate to distinguish unresolved wikilinks visually. */
  isWikilinkResolved?: (ref: string) => boolean;
  /** Called when hovering over a rendered wikilink. */
  onHoverLink?: (info: MarkdownLivePreviewLinkHover) => void;
  /** Called when the pointer leaves a rendered wikilink. */
  onLeaveLink?: () => void;
}

export const markdownLivePreviewConfigFacet = Facet.define<
  MarkdownLivePreviewConfig,
  MarkdownLivePreviewConfig
>({
  combine: (values) => {
    const merged: MarkdownLivePreviewConfig = {};
    for (const v of values) {
      if (v.onOpenLink !== undefined) merged.onOpenLink = v.onOpenLink;
      if (v.isWikilinkResolved !== undefined) merged.isWikilinkResolved = v.isWikilinkResolved;
      if (v.onHoverLink !== undefined) merged.onHoverLink = v.onHoverLink;
      if (v.onLeaveLink !== undefined) merged.onLeaveLink = v.onLeaveLink;
    }
    return merged;
  },
});

export function stripWikiBrackets(rawTarget: string, alias?: string): string {
  if (alias?.trim()) return alias.trim();
  const clean = rawTarget.replace(/^\[\[/, '').replace(/\]\]$/, '').replace(/\.md$/i, '');
  const leaf = clean.split('/').pop() ?? clean;
  return leaf.trim() || clean;
}

class MarkdownMarkerWidget extends WidgetType {
  constructor(
    private readonly kind: 'empty' | 'bullet' | 'ordered' | 'checked' | 'unchecked',
    private readonly label = '',
  ) {
    super();
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.setAttribute('aria-hidden', 'true');
    span.className = `cm-md-marker cm-md-marker-${this.kind}`;
    if (this.kind === 'bullet') span.textContent = '• ';
    if (this.kind === 'ordered') span.textContent = this.label;
    if (this.kind === 'checked') span.textContent = '☑ ';
    if (this.kind === 'unchecked') span.textContent = '☐ ';
    return span;
  }

  eq(other: MarkdownMarkerWidget): boolean {
    return this.kind === other.kind && this.label === other.label;
  }

  override ignoreEvent(event: Event): boolean {
    if (this.kind === 'checked' || this.kind === 'unchecked') {
      return event.type !== 'mousedown';
    }
    return true;
  }
}

const emptyMarkdownMarker = Decoration.replace({
  widget: new MarkdownMarkerWidget('empty'),
});
const bulletMarkdownMarker = Decoration.replace({
  widget: new MarkdownMarkerWidget('bullet'),
});
function orderedMarkdownMarker(label: string): Decoration {
  return Decoration.replace({
    widget: new MarkdownMarkerWidget('ordered', label),
  });
}
const checkedMarkdownMarker = Decoration.replace({
  widget: new MarkdownMarkerWidget('checked'),
});
const uncheckedMarkdownMarker = Decoration.replace({
  widget: new MarkdownMarkerWidget('unchecked'),
});

class MarkdownHorizontalRuleWidget extends WidgetType {
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.setAttribute('aria-hidden', 'true');
    span.className = 'cm-md-horizontal-rule';
    return span;
  }
}

const horizontalRuleMarker = Decoration.replace({
  widget: new MarkdownHorizontalRuleWidget(),
});

class MarkdownWikilinkIconWidget extends WidgetType {
  constructor(private readonly unresolved = false) {
    super();
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.setAttribute('aria-hidden', 'true');
    span.className = this.unresolved
      ? 'cm-md-wikilink-icon cm-md-wikilink-icon-unresolved'
      : 'cm-md-wikilink-icon';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '12');
    svg.setAttribute('height', '12');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    if (this.unresolved) {
      const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p1.setAttribute('d', 'M12 5v14');
      const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p2.setAttribute('d', 'M5 12h14');
      svg.appendChild(p1);
      svg.appendChild(p2);
    } else {
      const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p1.setAttribute('d', 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71');
      const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p2.setAttribute('d', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71');
      svg.appendChild(p1);
      svg.appendChild(p2);
    }
    span.appendChild(svg);
    return span;
  }

  eq(other: MarkdownWikilinkIconWidget): boolean {
    return this.unresolved === other.unresolved;
  }
}

const wikilinkPrefixMarker = Decoration.replace({
  widget: new MarkdownWikilinkIconWidget(false),
});
const wikilinkUnresolvedPrefixMarker = Decoration.replace({
  widget: new MarkdownWikilinkIconWidget(true),
});
const syntaxMarkerMark = Decoration.mark({ class: 'cm-md-syntax-marker' });
const inlineCodeMark = Decoration.mark({ class: 'cm-md-inline-code' });
const strikethroughMark = Decoration.mark({ class: 'cm-md-strikethrough' });

function makeWikilinkLabelMark(target: string, alias: string | undefined, unresolved: boolean): Decoration {
  const attributes: Record<string, string> = {
    'data-md-link-ref': target,
    'data-md-link-kind': 'wikilink',
  };
  if (alias !== undefined) attributes['data-md-link-alias'] = alias;
  return Decoration.mark({
    class: unresolved ? 'cm-md-wikilink cm-md-wikilink-unresolved' : 'cm-md-wikilink',
    attributes,
  });
}

function makeExtlinkLabelMark(url: string): Decoration {
  return Decoration.mark({
    class: 'cm-md-extlink',
    attributes: {
      'data-md-link-ref': url,
      'data-md-link-kind': 'extlink',
    },
  });
}

export const markdownLivePreviewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    /**
     * 围栏块行角色缓存(1-based 行号 → first/body/last)。只在 docChanged 时
     * 重算 —— buildDecorations 在 selectionSet / viewportChanged 时也会重跑,
     * 那两种更新不能触发全文档扫描。
     */
    fenceLines: Map<number, FenceLineRole>;

    constructor(view: EditorView) {
      this.fenceLines = computeFenceLineRoles(view.state.doc);
      this.decorations = this.buildDecorations(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged) {
        this.fenceLines = computeFenceLineRoles(update.state.doc);
      }
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        update.focusChanged ||
        update.state.facet(markdownLivePreviewConfigFacet) !==
          update.startState.facet(markdownLivePreviewConfigFacet)
      ) {
        this.decorations = this.buildDecorations(update.view);
      }
    }

    private buildDecorations(view: EditorView): DecorationSet {
      const builder = new RangeSetBuilder<Decoration>();
      const seen = new Set<number>();
      const tableLines = new Set<number>();
      const config = view.state.facet(markdownLivePreviewConfigFacet);

      for (const range of view.visibleRanges) {
        let line = view.state.doc.lineAt(range.from);
        while (line.from <= range.to) {
          const tableBlock = findMarkdownTableAtLine(view, line.number);
          if (tableBlock && !tableLines.has(line.number)) {
            const fromLine = view.state.doc.lineAt(tableBlock.from);
            const toLine = view.state.doc.lineAt(tableBlock.to);
            for (let n = fromLine.number; n <= toLine.number; n++) tableLines.add(n);
            line = view.state.doc.lineAt(tableBlock.to);
            if (line.to >= view.state.doc.length) break;
            line = view.state.doc.line(line.number + 1);
            continue;
          }
          if (!seen.has(line.from) && !tableLines.has(line.number)) {
            seen.add(line.from);
            const fenceRole = this.fenceLines.get(line.number);
            if (fenceRole) {
              builder.add(
                line.from,
                line.from,
                Decoration.line({ class: `cm-md-fence-line cm-md-fence-${fenceRole}` }),
              );
              if (fenceRole !== 'body') {
                const revealed =
                  view.hasFocus &&
                  view.state.selection.ranges.some(
                    (r) =>
                      Math.min(r.anchor, r.head) <= line.to &&
                      Math.max(r.anchor, r.head) >= line.from,
                  );
                if (!revealed && line.text.length > 0) {
                  builder.add(line.from, line.to, emptyMarkdownMarker);
                }
              }
            } else {
              const isActiveLine =
                view.hasFocus &&
                view.state.selection.ranges.some(
                  (r) =>
                    Math.min(r.anchor, r.head) <= line.to &&
                    Math.max(r.anchor, r.head) >= line.from,
                );
              const baseCls = markdownLineClass(line.text);
              const cls = [baseCls, isActiveLine ? 'cm-md-active-line' : null]
                .filter(Boolean)
                .join(' ');
              if (cls) builder.add(line.from, line.from, Decoration.line({ class: cls }));
              addMarkdownConcealDecorations(
                builder,
                line.from,
                line.text,
                getLineRevealRanges(view, line.from, line.to),
                config,
              );
            }
          }
          if (line.to >= view.state.doc.length) break;
          line = view.state.doc.line(line.number + 1);
        }
      }

      return builder.finish();
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
  },
);

/**
 * 被 live preview conceal 掉的字符区间(静态口径:编辑器未聚焦、无 reveal)。
 * 供文档内搜索排除不可见语法标记,确保命中数与可见高亮一致。
 */
export function collectMarkdownConcealedRanges(
  doc: EditorState['doc'],
  tableBlocks: MarkdownTableBlock[],
): DocSearchHiddenRange[] {
  const out: DocSearchHiddenRange[] = [];
  const fenceLines = computeFenceLineRoles(doc);
  const tableRanges = tableBlocks.map((block) => ({
    fromLine: doc.lineAt(block.from).number,
    toLine: doc.lineAt(block.to).number,
  }));
  let tableIndex = 0;
  for (let number = 1; number <= doc.lines; number++) {
    const line = doc.line(number);
    const role = fenceLines.get(number);
    if (role === 'body') continue;
    if (role === 'first' || role === 'last') {
      if (line.text.length > 0) out.push({ from: line.from, to: line.to });
      continue;
    }
    while (tableIndex < tableRanges.length && tableRanges[tableIndex].toLine < number) {
      tableIndex++;
    }
    if (
      tableIndex < tableRanges.length &&
      number >= tableRanges[tableIndex].fromLine &&
      number <= tableRanges[tableIndex].toLine
    ) {
      continue;
    }
    addMarkdownConcealDecorations(collectOnlyBuilder(out), line.from, line.text, []);
  }
  return out;
}

function collectOnlyBuilder(out: DocSearchHiddenRange[]): RangeSetBuilder<Decoration> {
  return {
    add: (from: number, to: number, value?: Decoration) => {
      if (!value || (value.spec && 'widget' in value.spec)) {
        out.push({ from, to });
      }
    },
  } as unknown as RangeSetBuilder<Decoration>;
}

// 多击序列(双击/三击)的位置锚点,避免 reveal 引发折行位移导致双击选错行。
const lastPrimaryClickPos = new WeakMap<EditorView, number>();

export const markdownMouseSelection = EditorView.domEventHandlers({
  mouseover(event, view) {
    const config = view.state.facet(markdownLivePreviewConfigFacet);
    if (!config.onHoverLink) return false;
    const linkEl =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-md-link-kind="wikilink"][data-md-link-ref]')
        : null;
    if (!linkEl) return false;
    const ref = linkEl.getAttribute('data-md-link-ref');
    if (!ref) return false;
    const alias = linkEl.getAttribute('data-md-link-alias') ?? undefined;
    config.onHoverLink({ ref, alias, rect: linkEl.getBoundingClientRect() });
    return false;
  },
  mouseout(event, view) {
    const config = view.state.facet(markdownLivePreviewConfigFacet);
    if (!config.onLeaveLink) return false;
    const fromLink =
      event.target instanceof Element
        ? event.target.closest('[data-md-link-kind="wikilink"][data-md-link-ref]')
        : null;
    if (!fromLink) return false;
    const toLink =
      event.relatedTarget instanceof Element
        ? event.relatedTarget.closest('[data-md-link-kind="wikilink"][data-md-link-ref]')
        : null;
    if (toLink === fromLink) return false;
    config.onLeaveLink();
    return false;
  },
  mousedown(event, view) {
    if (
      event.button !== 0 ||
      event.shiftKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    ) {
      return false;
    }
    const config = view.state.facet(markdownLivePreviewConfigFacet);
    if (config.onOpenLink && event.detail === 1) {
      const linkEl =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('[data-md-link-ref]')
          : null;
      const ref = linkEl?.getAttribute('data-md-link-ref');
      if (linkEl && ref) {
        const alias = linkEl.getAttribute('data-md-link-alias') ?? undefined;
        event.preventDefault();
        config.onLeaveLink?.();
        config.onOpenLink(ref, alias);
        return true;
      }
    }

    const checkboxTarget =
      event.target instanceof HTMLElement
        ? event.target.closest('.cm-md-marker-checked, .cm-md-marker-unchecked')
        : null;
    if (checkboxTarget && !view.state.readOnly && view.state.facet(EditorView.editable)) {
      const markerPos = view.posAtDOM(checkboxTarget);
      const line = view.state.doc.lineAt(markerPos);
      const match = /^(\s*[-*+]\s+\[)([ xX])(\])/.exec(line.text);
      if (match) {
        event.preventDefault();
        const boxStart = line.from + match[1].length;
        const nextMark = match[2] === ' ' ? 'x' : ' ';
        view.dispatch({ changes: { from: boxStart, to: boxStart + 1, insert: nextMark } });
        return true;
      }
    }

    const coordsPos = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
    if (coordsPos == null) return false;
    const storedPos = event.detail >= 2 ? lastPrimaryClickPos.get(view) : undefined;
    const pos =
      storedPos !== undefined
        ? Math.min(storedPos, view.state.doc.length)
        : coordsPos;
    if (event.detail === 1) lastPrimaryClickPos.set(view, coordsPos);

    if (event.detail === 2) {
      event.preventDefault();
      view.focus();
      const word = findVisibleWordAt(view, pos);
      view.dispatch({ selection: EditorSelection.range(word.from, word.to) });
      return true;
    }

    if (event.detail >= 3) {
      event.preventDefault();
      view.focus();
      const line = view.state.doc.lineAt(pos);
      view.dispatch({ selection: EditorSelection.range(line.from, line.to) });
      return true;
    }

    event.preventDefault();
    view.focus();
    view.dispatch({ selection: EditorSelection.cursor(pos) });

    const startX = event.clientX;
    const startY = event.clientY;
    let dragging = false;

    const cleanup = () => {
      document.removeEventListener('mousemove', onMouseMove, true);
      document.removeEventListener('mouseup', onMouseUp, true);
    };

    const onMouseMove = (moveEvent: MouseEvent) => {
      const moved = Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY);
      if (!dragging && moved <= 4) return;
      dragging = true;
      moveEvent.preventDefault();
      const head = view.posAtCoords({ x: moveEvent.clientX, y: moveEvent.clientY }, false);
      if (head == null) return;
      view.dispatch({ selection: EditorSelection.range(pos, head) });
    };

    const onMouseUp = (upEvent: MouseEvent) => {
      cleanup();
      upEvent.preventDefault();
      if (!dragging) {
        view.dispatch({ selection: EditorSelection.cursor(pos) });
      }
    };

    document.addEventListener('mousemove', onMouseMove, true);
    document.addEventListener('mouseup', onMouseUp, true);
    return true;
  },
});

function findVisibleWordAt(
  view: EditorView,
  pos: number,
): { from: number; to: number } {
  const line = view.state.doc.lineAt(pos);
  const text = line.text;
  const visibleStart = getVisibleContentStart(text);
  const localPos = pos - line.from;

  if (localPos < visibleStart) {
    return { from: line.from, to: line.from + visibleStart };
  }

  let from = localPos;
  let to = localPos;
  while (from > visibleStart && !isWordBoundaryChar(text[from - 1])) from--;
  while (to < text.length && !isWordBoundaryChar(text[to])) to++;
  if (from === to) {
    if (from > visibleStart) from--;
    else if (to < text.length) to++;
  }
  return { from: line.from + from, to: line.from + to };
}

function getVisibleContentStart(text: string): number {
  const heading = /^#{1,6}\s+/.exec(text);
  if (heading) return heading[0].length;
  const task = /^\s*[-*+]\s+\[[ xX]\]\s+/.exec(text);
  if (task) return task[0].length;
  const bullet = /^\s*[-*+]\s+/.exec(text);
  if (bullet) return bullet[0].length;
  const ordered = /^\s*\d+[.)]\s+/.exec(text);
  if (ordered) return ordered[0].length;
  const quote = /^\s*>\s?/.exec(text);
  if (quote) return quote[0].length;
  return 0;
}

function isWordBoundaryChar(char: string): boolean {
  return /[\s\p{P}\p{S}]/u.test(char);
}

function markdownLineClass(text: string): string | null {
  const heading = /^(#{1,6})\s+/.exec(text);
  if (heading) return `cm-md-heading-line cm-md-heading-${heading[1].length}`;
  if (/^\s*>\s*\[!\w+\]/.test(text)) return 'cm-md-quote-line cm-md-callout-line';
  if (/^\s*>\s?/.test(text)) return 'cm-md-quote-line';
  const task = /^\s*[-*+]\s+\[([ xX])\]\s+/.exec(text);
  if (task) {
    return task[1].toLowerCase() === 'x'
      ? 'cm-md-list-line cm-md-task-line cm-md-task-done'
      : 'cm-md-list-line cm-md-task-line';
  }
  if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(text)) return 'cm-md-list-line';
  if (/^\s*\|.*\|\s*$/.test(text)) return 'cm-md-table-line';
  if (/^\s*(```|~~~)/.test(text)) return 'cm-md-fence-line';
  return null;
}

function addMarkdownConcealDecorations(
  builder: RangeSetBuilder<Decoration>,
  lineFrom: number,
  text: string,
  revealRanges: Array<{ from: number; to: number }>,
  config?: MarkdownLivePreviewConfig,
): void {
  const heading = /^(#{1,6})\s+/.exec(text);
  if (heading) {
    addConcealUnlessRevealed(
      builder,
      lineFrom,
      0,
      heading[0].length,
      revealRanges,
      emptyMarkdownMarker,
      { revealStart: heading[0].length, revealEnd: text.length },
      syntaxMarkerMark,
    );
    addInlineMarkerConceals(builder, lineFrom, text, heading[0].length, revealRanges, config);
    return;
  }

  const task = /^(\s*)[-*+]\s+\[([ xX])\]\s+/.exec(text);
  if (task) {
    const marker = task[2].toLowerCase() === 'x' ? checkedMarkdownMarker : uncheckedMarkdownMarker;
    addConcealUnlessRevealed(
      builder,
      lineFrom,
      task[1].length,
      task[0].length,
      revealRanges,
      marker,
      { revealStart: task[1].length, revealEnd: task[1].length + 1 },
    );
    addInlineMarkerConceals(builder, lineFrom, text, task[0].length, revealRanges, config);
    return;
  }

  const bullet = /^(\s*)[-*+]\s+/.exec(text);
  if (bullet) {
    addConcealUnlessRevealed(
      builder,
      lineFrom,
      bullet[1].length,
      bullet[0].length,
      revealRanges,
      bulletMarkdownMarker,
      { revealStart: bullet[1].length, revealEnd: bullet[1].length + 1 },
    );
    addInlineMarkerConceals(builder, lineFrom, text, bullet[0].length, revealRanges, config);
    return;
  }

  const ordered = /^(\s*)(\d+[.)])\s+/.exec(text);
  if (ordered) {
    addConcealUnlessRevealed(
      builder,
      lineFrom,
      ordered[1].length,
      ordered[0].length,
      revealRanges,
      orderedMarkdownMarker(`${ordered[2]} `),
      { revealStart: ordered[1].length, revealEnd: ordered[1].length + ordered[2].length },
    );
    addInlineMarkerConceals(builder, lineFrom, text, ordered[0].length, revealRanges, config);
    return;
  }

  const quote = /^(\s*)>\s?/.exec(text);
  if (quote) {
    addConcealUnlessRevealed(
      builder,
      lineFrom,
      quote[1].length,
      quote[0].length,
      revealRanges,
      emptyMarkdownMarker,
      { revealStart: quote[0].length, revealEnd: text.length },
      syntaxMarkerMark,
    );
    addInlineMarkerConceals(builder, lineFrom, text, quote[0].length, revealRanges, config);
    return;
  }

  if (/^\s*(```|~~~)/.test(text)) return;
  const horizontalRule = /^(\s*)(?:-{3,}|\*{3,}|_{3,})\s*$/.exec(text);
  if (horizontalRule) {
    addConcealUnlessRevealed(
      builder,
      lineFrom,
      horizontalRule[1].length,
      text.length,
      revealRanges,
      horizontalRuleMarker,
      { revealStart: horizontalRule[1].length, revealEnd: text.length },
    );
    return;
  }
  addInlineMarkerConceals(builder, lineFrom, text, 0, revealRanges, config);
}

function addInlineMarkerConceals(
  builder: RangeSetBuilder<Decoration>,
  lineFrom: number,
  text: string,
  minIndex: number,
  revealRanges: Array<{ from: number; to: number }>,
  config?: MarkdownLivePreviewConfig,
): void {
  const codeSpans: Array<{ from: number; to: number }> = [];
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    if (match.index != null && match.index >= minIndex) {
      codeSpans.push({ from: match.index, to: match.index + match[0].length });
    }
  }
  const boldSpans: Array<{ from: number; to: number }> = [];
  for (const match of text.matchAll(/\*\*([^*\n]+)\*\*/g)) {
    if (match.index != null && match.index >= minIndex) {
      const start = match.index;
      const end = start + match[0].length;
      if (!codeSpans.some((s) => start < s.to && end > s.from)) {
        boldSpans.push({ from: start, to: end });
      }
    }
  }
  const ranges = [
    ...getPairedMarkerConceals(text, /\*\*([^*\n]+)\*\*/g, 2, minIndex, revealRanges, codeSpans),
    ...getItalicConceals(text, minIndex, revealRanges, codeSpans, boldSpans),
    ...getPairedMarkerConceals(text, /~~([^~\n]+)~~/g, 2, minIndex, revealRanges, codeSpans, strikethroughMark),
    ...getInlineCodeConceals(text, minIndex, revealRanges),
    ...getExtlinkDecorations(text, minIndex, revealRanges, codeSpans),
    ...getWikilinkDecorations(text, minIndex, revealRanges, codeSpans, config),
  ].sort((a, b) => a.from - b.from || a.to - b.to);

  let lastEnd = -1;
  for (const range of ranges) {
    if (range.from < lastEnd) continue;
    builder.add(lineFrom + range.from, lineFrom + range.to, range.decoration);
    lastEnd = range.to;
  }
}

function getInlineCodeConceals(
  text: string,
  minIndex: number,
  revealRanges: Array<{ from: number; to: number }>,
): Array<{ from: number; to: number; decoration: Decoration }> {
  const ranges: Array<{ from: number; to: number; decoration: Decoration }> = [];
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const start = match.index;
    if (start == null || start < minIndex) continue;
    const end = start + match[0].length;
    const shouldReveal = rangeTouchesAnyReveal(start + 1, end - 1, revealRanges);
    const deco = shouldReveal ? syntaxMarkerMark : emptyMarkdownMarker;
    ranges.push({ from: start, to: start + 1, decoration: deco });
    if (start + 1 < end - 1) {
      ranges.push({ from: start + 1, to: end - 1, decoration: inlineCodeMark });
    }
    ranges.push({ from: end - 1, to: end, decoration: deco });
  }
  return ranges;
}

function getPairedMarkerConceals(
  text: string,
  regex: RegExp,
  markerLength: number,
  minIndex: number,
  revealRanges: Array<{ from: number; to: number }>,
  excludedSpans: ReadonlyArray<{ from: number; to: number }>,
  innerMark?: Decoration,
): Array<{ from: number; to: number; decoration: Decoration }> {
  const ranges: Array<{ from: number; to: number; decoration: Decoration }> = [];
  for (const match of text.matchAll(regex)) {
    const start = match.index;
    if (start == null || start < minIndex) continue;
    const end = start + match[0].length;
    if (excludedSpans.some((span) => start < span.to && end > span.from)) continue;
    const shouldReveal = rangeTouchesAnyReveal(
      start + markerLength,
      end - markerLength,
      revealRanges,
    );
    const deco = shouldReveal ? syntaxMarkerMark : emptyMarkdownMarker;
    ranges.push({ from: start, to: start + markerLength, decoration: deco });
    if (innerMark && start + markerLength < end - markerLength) {
      ranges.push({ from: start + markerLength, to: end - markerLength, decoration: innerMark });
    }
    ranges.push({ from: end - markerLength, to: end, decoration: deco });
  }
  return ranges;
}

function getItalicConceals(
  text: string,
  minIndex: number,
  revealRanges: Array<{ from: number; to: number }>,
  codeSpans: ReadonlyArray<{ from: number; to: number }>,
  boldSpans: ReadonlyArray<{ from: number; to: number }>,
): Array<{ from: number; to: number; decoration: Decoration }> {
  const ranges: Array<{ from: number; to: number; decoration: Decoration }> = [];
  for (const match of text.matchAll(/(?<!\*)\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/g)) {
    const start = match.index;
    if (start == null || start < minIndex) continue;
    const end = start + match[0].length;
    if (codeSpans.some((span) => start < span.to && end > span.from)) continue;
    if (boldSpans.some((span) => start < span.to && end > span.from)) continue;
    const shouldReveal = rangeTouchesAnyReveal(start + 1, end - 1, revealRanges);
    const deco = shouldReveal ? syntaxMarkerMark : emptyMarkdownMarker;
    ranges.push(
      { from: start, to: start + 1, decoration: deco },
      { from: end - 1, to: end, decoration: deco },
    );
  }
  return ranges;
}

function getExtlinkDecorations(
  text: string,
  minIndex: number,
  revealRanges: Array<{ from: number; to: number }>,
  codeSpans: ReadonlyArray<{ from: number; to: number }>,
): Array<{ from: number; to: number; decoration: Decoration }> {
  const ranges: Array<{ from: number; to: number; decoration: Decoration }> = [];
  for (const match of text.matchAll(/\[([^\]\n]+)\]\(([^)\s\n]+)\)/g)) {
    const start = match.index;
    if (start == null || start < minIndex) continue;
    if (start > 0 && (text[start - 1] === '!' || text[start - 1] === '[')) continue;
    const end = start + match[0].length;
    if (codeSpans.some((span) => start < span.to && end > span.from)) continue;
    const labelStart = start + 1;
    const labelEnd = labelStart + match[1].length;
    const url = match[2];
    const shouldReveal = rangeTouchesAnyReveal(start, end, revealRanges);
    if (shouldReveal) {
      ranges.push(
        { from: start, to: labelStart, decoration: syntaxMarkerMark },
        { from: labelEnd, to: end, decoration: syntaxMarkerMark },
      );
      continue;
    }
    ranges.push(
      { from: start, to: labelStart, decoration: emptyMarkdownMarker },
      { from: labelStart, to: labelEnd, decoration: makeExtlinkLabelMark(url) },
      { from: labelEnd, to: end, decoration: emptyMarkdownMarker },
    );
  }
  return ranges;
}

function getWikilinkDecorations(
  text: string,
  minIndex: number,
  revealRanges: Array<{ from: number; to: number }>,
  codeSpans: ReadonlyArray<{ from: number; to: number }>,
  config?: MarkdownLivePreviewConfig,
): Array<{ from: number; to: number; decoration: Decoration }> {
  const ranges: Array<{ from: number; to: number; decoration: Decoration }> = [];
  for (const match of text.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
    const start = match.index;
    if (start == null || start < minIndex) continue;
    if (start > 0 && text[start - 1] === '!') continue;
    const end = start + match[0].length;
    if (codeSpans.some((span) => start < span.to && end > span.from)) continue;
    const shouldReveal = rangeTouchesAnyReveal(start, end, revealRanges);
    if (shouldReveal) {
      ranges.push(
        { from: start, to: start + 2, decoration: syntaxMarkerMark },
        { from: end - 2, to: end, decoration: syntaxMarkerMark },
      );
      continue;
    }
    const inner = match[1];
    const innerStart = start + 2;
    const innerEnd = end - 2;
    const pipeIdx = inner.indexOf('|');
    const target = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
    const alias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1) : undefined;
    const unresolved = config?.isWikilinkResolved ? !config.isWikilinkResolved(target) : false;
    let displayStart = innerStart;
    let displayEnd = innerEnd;
    if (pipeIdx >= 0) {
      displayStart = innerStart + pipeIdx + 1;
    } else {
      const slashIdx = inner.lastIndexOf('/');
      if (slashIdx >= 0) displayStart = innerStart + slashIdx + 1;
      if (inner.slice(displayStart - innerStart).toLowerCase().endsWith('.md')) {
        displayEnd = innerEnd - 3;
      }
    }
    if (displayStart < displayEnd) {
      ranges.push(
        {
          from: start,
          to: displayStart,
          decoration: unresolved ? wikilinkUnresolvedPrefixMarker : wikilinkPrefixMarker,
        },
        {
          from: displayStart,
          to: displayEnd,
          decoration: makeWikilinkLabelMark(target, alias, unresolved),
        },
        { from: displayEnd, to: end, decoration: emptyMarkdownMarker },
      );
    } else {
      ranges.push(
        { from: start, to: start + 2, decoration: emptyMarkdownMarker },
        { from: end - 2, to: end, decoration: emptyMarkdownMarker },
      );
    }
  }
  return ranges;
}

function getLineRevealRanges(
  view: EditorView,
  lineFrom: number,
  lineTo: number,
): Array<{ from: number; to: number }> {
  if (!view.hasFocus) return [];
  const out: Array<{ from: number; to: number }> = [];
  for (const range of view.state.selection.ranges) {
    const from = Math.max(Math.min(range.anchor, range.head), lineFrom);
    const to = Math.min(Math.max(range.anchor, range.head), lineTo);
    if (range.empty) {
      if (range.anchor >= lineFrom && range.anchor <= lineTo) {
        const local = range.anchor - lineFrom;
        out.push({ from: local, to: local });
      }
    } else if (from <= to) {
      out.push({ from: from - lineFrom, to: to - lineFrom });
    }
  }
  return out;
}

function addConcealUnlessRevealed(
  builder: RangeSetBuilder<Decoration>,
  lineFrom: number,
  from: number,
  to: number,
  revealRanges: Array<{ from: number; to: number }>,
  conceal: Decoration,
  revealArea: { revealStart: number; revealEnd: number },
  revealedMark?: Decoration,
): void {
  if (rangeTouchesAnyReveal(revealArea.revealStart, revealArea.revealEnd, revealRanges)) {
    if (revealedMark && from < to) {
      builder.add(lineFrom + from, lineFrom + to, revealedMark);
    }
    return;
  }
  builder.add(lineFrom + from, lineFrom + to, conceal);
}

function rangeTouchesAnyReveal(
  from: number,
  to: number,
  revealRanges: Array<{ from: number; to: number }>,
): boolean {
  return revealRanges.some((range) => {
    if (range.from === range.to) return range.from >= from && range.from < to;
    return range.from < to && range.to > from;
  });
}

export function toggleMarkdownStrong(view: EditorView): boolean {
  const transaction = view.state.changeByRange((range) => {
    const doc = view.state.doc;
    const from = Math.min(range.anchor, range.head);
    const to = Math.max(range.anchor, range.head);
    const line = doc.lineAt(from);
    const lineText = line.text;
    const overlappedStrong = findOverlappingStrong(lineText, from, to, line.from);
    if (overlappedStrong) {
      const selectionFrom = range.empty
        ? clamp(range.from - 2, overlappedStrong.openFrom, overlappedStrong.closeFrom - 2)
        : Math.max(from - 2, overlappedStrong.openFrom);
      const selectionTo = range.empty
        ? selectionFrom
        : Math.min(to - 2, overlappedStrong.closeFrom - 2);
      return {
        changes: [
          { from: overlappedStrong.closeFrom, to: overlappedStrong.closeTo },
          { from: overlappedStrong.openFrom, to: overlappedStrong.openTo },
        ],
        range: range.empty
          ? EditorSelection.cursor(selectionFrom)
          : EditorSelection.range(selectionFrom, selectionTo),
      };
    }

    if (!range.empty) {
      return {
        changes: [
          { from: to, insert: '**' },
          { from, insert: '**' },
        ],
        range: EditorSelection.range(from + 2, to + 2),
      };
    }

    const word = findMarkdownStrongTarget(doc, range.from);
    if (word) {
      return {
        changes: [
          { from: word.to, insert: '**' },
          { from: word.from, insert: '**' },
        ],
        range: EditorSelection.range(word.from + 2, word.to + 2),
      };
    }

    return {
      changes: { from: range.from, insert: '****' },
      range: EditorSelection.cursor(range.from + 2),
    };
  });

  view.dispatch(transaction, { userEvent: 'input' });
  return true;
}

function handleMarkdownEnter(view: EditorView): boolean {
  const selection = view.state.selection.main;
  if (!selection.empty) return false;
  if (insertMarkdownTable(view, selection.from, { requireSlashCommand: true })) return true;

  const line = view.state.doc.lineAt(selection.from);
  const before = line.text.slice(0, selection.from - line.from);
  const taskMatch = /^(\s*[-*+]\s+)\[[ xX]\]\s+/.exec(before);
  if (taskMatch) {
    if (before.trim() === '-' || /^[-*+]\s+\[[ xX]\]$/.test(line.text.trim())) {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: EditorSelection.cursor(line.from),
        userEvent: 'input',
      });
      return true;
    }
    const insert = `\n${taskMatch[1]}[ ] `;
    view.dispatch({
      changes: { from: selection.from, to: selection.to, insert },
      selection: EditorSelection.cursor(selection.from + insert.length),
      userEvent: 'input',
    });
    return true;
  }
  return false;
}

export function insertMarkdownTable(
  view: EditorView,
  pos: number,
  opts?: { requireSlashCommand?: boolean },
): boolean {
  const line = view.state.doc.lineAt(pos);
  const table = '| Header 1 | Header 2 |\n| --- | --- |\n|  |  |\n|  |  |';
  const trimmed = line.text.trim();

  if (opts?.requireSlashCommand && trimmed !== '/table') return false;

  const prevLine = line.number > 1 ? view.state.doc.line(line.number - 1).text : '';
  const nextLine = line.number < view.state.doc.lines ? view.state.doc.line(line.number + 1).text : '';
  const prefix = trimmed.length === 0 && isMarkdownTableSourceLine(prevLine) ? '\n' : '';
  const suffix = trimmed.length === 0 && isMarkdownTableSourceLine(nextLine) ? '\n' : '';
  const insert =
    trimmed === '/table'
      ? { from: line.from, to: line.to, text: table }
      : trimmed.length === 0
        ? { from: line.from, to: line.to, text: `${prefix}${table}${suffix}` }
        : {
            from: line.to,
            to: line.to,
            text: `${line.to < view.state.doc.length ? '\n\n' : '\n'}${table}${isMarkdownTableSourceLine(nextLine) ? '\n' : ''}`,
          };

  view.dispatch({
    changes: { from: insert.from, to: insert.to, insert: insert.text },
    selection: EditorSelection.cursor(insert.from + insert.text.length),
    userEvent: 'input',
  });
  return true;
}

function isMarkdownTableSourceLine(text: string): boolean {
  return /^\s*\|.*\|\s*$/.test(text);
}

function findOverlappingStrong(
  text: string,
  from: number,
  to: number,
  lineFrom: number,
): { openFrom: number; openTo: number; closeFrom: number; closeTo: number } | null {
  for (const match of text.matchAll(/\*\*([^*\n]+)\*\*/g)) {
    const start = match.index;
    if (start == null) continue;
    const openFrom = lineFrom + start;
    const openTo = lineFrom + start + 2;
    const closeFrom = lineFrom + start + match[0].length - 2;
    const closeTo = lineFrom + start + match[0].length;
    if (from === to) {
      if (from >= openTo && from <= closeFrom) {
        return { openFrom, openTo, closeFrom, closeTo };
      }
    } else if (from < closeTo && to > openFrom) {
      return { openFrom, openTo, closeFrom, closeTo };
    }
  }
  return null;
}

function findMarkdownStrongTarget(
  doc: EditorState['doc'],
  pos: number,
): { from: number; to: number } | null {
  const line = doc.lineAt(pos);
  let from = pos;
  let to = pos;
  const text = line.text;
  let local = pos - line.from;

  if (local > 0 && (local === text.length || isMarkdownStrongBoundary(text[local]))) {
    local -= 1;
  }
  if (local < 0 || local >= text.length || isMarkdownStrongBoundary(text[local])) {
    return null;
  }

  from = line.from + local;
  to = line.from + local + 1;
  while (from > line.from && !isMarkdownStrongBoundary(doc.sliceString(from - 1, from))) {
    from--;
  }
  while (to < line.to && !isMarkdownStrongBoundary(doc.sliceString(to, to + 1))) {
    to++;
  }
  return from < to ? { from, to } : null;
}

function isMarkdownStrongBoundary(char: string | undefined): boolean {
  return !char || /[\s\p{P}\p{S}]/u.test(char);
}

export const markdownFormattingKeymap = Prec.high(keymap.of([
  {
    key: 'Mod-z',
    run: (view) => runHistoryCommandPreservingScroll(view, undo),
  },
  {
    key: 'Mod-Shift-z',
    run: (view) => runHistoryCommandPreservingScroll(view, redo),
  },
  {
    key: 'Mod-y',
    run: (view) => runHistoryCommandPreservingScroll(view, redo),
  },
  {
    key: 'Enter',
    run: handleMarkdownEnter,
  },
  {
    key: 'Mod-b',
    run: toggleMarkdownStrong,
  },
]));
