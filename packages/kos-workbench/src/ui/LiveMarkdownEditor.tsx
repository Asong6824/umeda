import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { VaultSummary } from '@cindy/device-link';
import { displayTitle, parseWikilinkTarget, resolveReference } from '../documents';
import { CARD_KIND_LABEL, cardsFromFiles, isWhiteboard } from '../cards/model';
import { mentionLink } from '../cards/links';
import { t } from '../messages';

function detectMention(text: string, caret: number): { start: number; end: number; query: string } | null {
  const before = text.slice(0, caret);
  const wiki = /\[\[([^[\]]{0,60})$/.exec(before);
  if (wiki) return { start: caret - wiki[0].length, end: caret, query: wiki[1] };
  const at = /(^|\s)@([^\s@[\]]{0,40})$/.exec(before);
  if (at) return { start: caret - at[2].length - 1, end: caret, query: at[2] };
  return null;
}

type Block =
  | { kind: 'line'; startLine: number; text: string }
  | { kind: 'code'; startLine: number; endLine: number; lang: string; code: string; raw: string }
  | { kind: 'table'; startLine: number; endLine: number; rows: string[][]; raw: string };

export function stripWikiBrackets(rawTarget: string, alias?: string): string {
  if (alias?.trim()) return alias.trim();
  const clean = rawTarget.replace(/^\[\[/, '').replace(/\]\]$/, '').replace(/\.md$/i, '');
  const leaf = clean.split('/').pop() ?? clean;
  return leaf.trim() || clean;
}

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^```([\w-]*)\s*$/);
    if (fence) {
      const start = i;
      const lang = fence[1] || 'code';
      const inner: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        inner.push(lines[i]);
        i++;
      }
      const end = i < lines.length ? i : lines.length - 1;
      if (i < lines.length) i++;
      blocks.push({ kind: 'code', startLine: start, endLine: end, lang, code: inner.join('\n'), raw: lines.slice(start, end + 1).join('\n') });
      continue;
    }
    if (line.trim().startsWith('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const start = i;
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        tableLines.push(lines[i]);
        i++;
      }
      const parseRow = (row: string) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
      const rows = tableLines.filter((_, idx) => idx !== 1).map(parseRow);
      blocks.push({ kind: 'table', startLine: start, endLine: i - 1, rows, raw: tableLines.join('\n') });
      continue;
    }
    blocks.push({ kind: 'line', startLine: i, text: line });
    i++;
  }
  return blocks;
}

function renderInline(
  text: string,
  onOpenLink?: (ref: string, alias?: string) => void,
  resolveLink?: (ref: string) => VaultSummary | undefined,
  onHoverLink?: (ref: string, alias: string | undefined, target: VaultSummary | undefined, rect: DOMRect) => void,
  onLeaveLink?: () => void,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|~~([^~]+)~~)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(text))) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    if (match[2] !== undefined) {
      const target = match[2];
      const alias = match[3];
      const label = stripWikiBrackets(target, alias);
      const resolved = resolveLink?.(target);
      const unresolved = resolveLink ? !resolved : false;
      nodes.push(
        <a key={key++} className={`kos-wikilink${unresolved ? ' is-unresolved' : ''}`} href={`#${encodeURIComponent(target)}`}
          title={unresolved ? t('linkUnresolvedHint') : resolved ? displayTitle(resolved) : label}
          onMouseEnter={event => onHoverLink?.(target, alias, resolved, event.currentTarget.getBoundingClientRect())}
          onMouseLeave={() => onLeaveLink?.()}
          onClick={event => { event.preventDefault(); event.stopPropagation(); onLeaveLink?.(); onOpenLink?.(target, alias); }}>
          <span className="kos-wikilink-icon" aria-hidden="true">{unresolved ? '+' : '↗'}</span>
          <span>{label}</span>
        </a>,
      );
    } else if (match[4] !== undefined && match[5] !== undefined) {
      const label = match[4], url = match[5];
      nodes.push(
        <a key={key++} className="kos-extlink" href={url}
          onClick={event => { event.preventDefault(); event.stopPropagation(); onOpenLink?.(url); }}>
          {label}
        </a>,
      );
    } else if (match[6] !== undefined) {
      nodes.push(<code key={key++} className="kos-inline-code">{match[6]}</code>);
    } else if (match[7] !== undefined) {
      nodes.push(<strong key={key++}>{match[7]}</strong>);
    } else if (match[8] !== undefined) {
      nodes.push(<em key={key++}>{match[8]}</em>);
    } else if (match[9] !== undefined) {
      nodes.push(<del key={key++}>{match[9]}</del>);
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function extractActiveSyntax(line: string): { prefix: string; rest: string; headingLevel: number } {
  const heading = line.match(/^(#{1,6})(\s+)(.*)$/);
  if (heading) return { prefix: heading[1], rest: heading[3], headingLevel: heading[1].length };
  const task = line.match(/^(\s*-\s+\[[ xX]\])(\s+)(.*)$/);
  if (task) return { prefix: task[1], rest: task[3], headingLevel: 0 };
  const quote = line.match(/^(>+)(\s+)(.*)$/);
  if (quote) return { prefix: quote[1], rest: quote[3], headingLevel: 0 };
  const bullet = line.match(/^(\s*[-*+])(\s+)(.*)$/);
  if (bullet) return { prefix: bullet[1], rest: bullet[3], headingLevel: 0 };
  return { prefix: '', rest: line, headingLevel: 0 };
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
  onKeyDown?(event: KeyboardEvent<HTMLTextAreaElement>): void;
  ariaLabel?: string;
}) {
  const blocks = useMemo(() => parseBlocks(value), [value]);
  const [activeBlock, setActiveBlock] = useState<number | null>(autoFocus ? 0 : null);
  const [cursor, setCursor] = useState(0);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [hoverPreview, setHoverPreview] = useState<{ label: string; target?: VaultSummary; x: number; y: number } | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const activeRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  const allFiles = files();
  const resolveLink = useCallback((ref: string) => resolveReference(ref, currentPath, allFiles), [allFiles, currentPath]);
  const handleHoverLink = useCallback((ref: string, alias: string | undefined, target: VaultSummary | undefined, rect: DOMRect) => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => {
      const parsed = parseWikilinkTarget(ref);
      const label = stripWikiBrackets(parsed.path || ref, alias);
      setHoverPreview({
        label: target ? displayTitle(target) : label,
        target,
        x: Math.max(12, Math.min((typeof window !== 'undefined' ? window.innerWidth : 900) - 292, rect.left)),
        y: Math.min((typeof window !== 'undefined' ? window.innerHeight : 700) - 140, rect.bottom + 8),
      });
    }, 240);
  }, []);
  const handleLeaveLink = useCallback(() => {
    clearTimeout(hoverTimer.current);
    setHoverPreview(null);
  }, []);

  useEffect(() => {
    if (activeBlock === null) return;
    const el = activeRef.current;
    if (!el) return;
    el.focus();
    el.style.height = 'auto';
    el.style.height = `${Math.max(24, el.scrollHeight)}px`;
  }, [activeBlock, value]);

  const activeText = activeBlock !== null && blocks[activeBlock]
    ? blocks[activeBlock].kind === 'line' ? blocks[activeBlock].text : blocks[activeBlock].raw
    : '';

  const mention = useMemo(() => detectMention(activeText, cursor), [activeText, cursor]);
  const mentionOptions = useMemo(() => {
    if (!mention) return [];
    const term = mention.query.trim().toLocaleLowerCase();
    const list: Array<{ file: VaultSummary; title: string; kindLabel: string }> = [];
    for (const card of cardsFromFiles(allFiles)) {
      if (card.file.path === currentPath) continue;
      if (term && !`${card.title} ${card.file.path} ${(card.file.aliases ?? []).join(' ')}`.toLocaleLowerCase().includes(term)) continue;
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

  const updateBlockRaw = useCallback((blockIndex: number, nextRaw: string) => {
    const lines = value.split('\n');
    const block = blocks[blockIndex];
    if (!block) return;
    const end = block.kind === 'line' ? block.startLine : block.endLine;
    const replacement = nextRaw.split('\n');
    lines.splice(block.startLine, end - block.startLine + 1, ...replacement);
    onValueChange(lines.join('\n'));
  }, [blocks, onValueChange, value]);

  const toggleCheckbox = useCallback((lineIndex: number) => {
    const lines = value.split('\n');
    const line = lines[lineIndex];
    if (!line) return;
    if (/^(\s*-\s+)\[ \]/.test(line)) lines[lineIndex] = line.replace(/^(\s*-\s+)\[ \]/, '$1[x]');
    else if (/^(\s*-\s+)\[[xX]\]/.test(line)) lines[lineIndex] = line.replace(/^(\s*-\s+)\[[xX]\]/, '$1[ ]');
    onValueChange(lines.join('\n'));
  }, [onValueChange, value]);

  const pickMention = (file: VaultSummary) => {
    if (activeBlock === null || !mention) return;
    const inserted = mentionLink(file);
    const nextRaw = `${activeText.slice(0, mention.start)}${inserted}${activeText.slice(mention.end)}`;
    updateBlockRaw(activeBlock, nextRaw);
    const nextPos = mention.start + inserted.length;
    setCursor(nextPos);
    requestAnimationFrame(() => activeRef.current?.setSelectionRange(nextPos, nextPos));
  };

  const applySnippet = (kind: 'heading' | 'bold' | 'wikilink' | 'checkbox' | 'code' | 'quote' | 'dismiss') => {
    if (kind === 'dismiss') { setActiveBlock(null); return; }
    const targetIdx = activeBlock ?? Math.max(0, blocks.length - 1);
    const current = blocks[targetIdx];
    const raw = current ? (current.kind === 'line' ? current.text : current.raw) : '';
    let next = raw;
    if (kind === 'heading') next = raw.startsWith('### ') ? raw.slice(4) : `### ${raw}`;
    else if (kind === 'bold') next = `${raw}**文本**`;
    else if (kind === 'wikilink') next = `${raw}[[`;
    else if (kind === 'checkbox') next = raw.startsWith('- [ ] ') ? raw.slice(6) : `- [ ] ${raw}`;
    else if (kind === 'code') next = `${raw}\`code\``;
    else if (kind === 'quote') next = raw.startsWith('> ') ? raw.slice(2) : `> ${raw}`;
    updateBlockRaw(targetIdx, next);
    setActiveBlock(targetIdx);
    setCursor(next.length);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>, blockIndex: number) => {
    if (mention && mentionOptions.length > 0) {
      if (event.key === 'ArrowDown') { event.preventDefault(); setMentionIdx(i => (i + 1) % mentionOptions.length); return; }
      if (event.key === 'ArrowUp') { event.preventDefault(); setMentionIdx(i => (i - 1 + mentionOptions.length) % mentionOptions.length); return; }
      if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); pickMention(mentionOptions[mentionIdx % mentionOptions.length].file); return; }
      if (event.key === 'Escape') { event.preventDefault(); setCursor(0); return; }
    }
    const block = blocks[blockIndex];
    if (block?.kind === 'line') {
      const el = event.currentTarget;
      if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.nativeEvent.isComposing) {
        event.preventDefault();
        const pos = el.selectionStart ?? block.text.length;
        const before = block.text.slice(0, pos);
        const after = block.text.slice(pos);
        const taskContinue = before.match(/^(\s*-\s+)\[[ xX]\]\s+/) && before.trim() !== '- [ ]' ? `${before.match(/^(\s*-\s+)/)![1]}[ ] ` : '';
        const lines = value.split('\n');
        lines.splice(block.startLine, 1, before, `${taskContinue}${after}`);
        onValueChange(lines.join('\n'));
        setActiveBlock(blockIndex + 1);
        setCursor(taskContinue.length);
        return;
      }
      if (event.key === 'Backspace' && el.selectionStart === 0 && el.selectionEnd === 0 && blockIndex > 0) {
        const prev = blocks[blockIndex - 1];
        if (prev.kind === 'line') {
          event.preventDefault();
          const lines = value.split('\n');
          const merged = prev.text + block.text;
          lines.splice(prev.startLine, 2, merged);
          onValueChange(lines.join('\n'));
          setActiveBlock(blockIndex - 1);
          setCursor(prev.text.length);
          return;
        }
      }
      if (event.key === 'ArrowUp' && el.selectionStart === 0 && blockIndex > 0) {
        event.preventDefault();
        setActiveBlock(blockIndex - 1);
        return;
      }
      if (event.key === 'ArrowDown' && el.selectionStart === block.text.length && blockIndex < blocks.length - 1) {
        event.preventDefault();
        setActiveBlock(blockIndex + 1);
        return;
      }
    }
    onKeyDown?.(event);
  };

  return <div className={`live-md-editor${compact ? ' is-compact' : ''}`} role="region" aria-label={ariaLabel ?? t('content')}>
    <div className="live-md-blocks">
      {blocks.map((block, idx) => {
        const isActive = activeBlock === idx && !disabled;
        if (isActive) {
          const raw = block.kind === 'line' ? block.text : block.raw;
          const syntax = block.kind === 'line' ? extractActiveSyntax(raw) : { prefix: '', rest: raw, headingLevel: 0 };
          return <div key={idx} className={`live-md-active-line${syntax.headingLevel ? ` is-h${Math.min(3, syntax.headingLevel)}` : ''}`}>
            {syntax.prefix && <span className="live-md-syntax-badge" aria-hidden="true">{syntax.prefix}</span>}
            <textarea
              ref={activeRef}
              rows={block.kind === 'line' ? 1 : Math.min(14, raw.split('\n').length + 1)}
              className="live-md-input"
              aria-label={ariaLabel ?? t('content')}
              value={raw}
              disabled={disabled}
              placeholder={idx === 0 ? placeholder : undefined}
              onChange={event => {
                setCursor(event.target.selectionStart ?? event.target.value.length);
                updateBlockRaw(idx, event.target.value);
              }}
              onSelect={event => setCursor(event.currentTarget.selectionStart ?? 0)}
              onKeyDown={event => handleKeyDown(event, idx)}
            />
            {mention && mentionOptions.length > 0 && <div className="live-md-mentions" role="listbox">
              {mentionOptions.map((item, i) => (
                <button key={item.file.path} type="button" role="option" aria-selected={i === mentionIdx % mentionOptions.length}
                  onPointerDown={event => { event.preventDefault(); pickMention(item.file); }}>
                  <span className="live-md-mention-title">{item.title}</span>
                  <span className="live-md-mention-kind">{item.kindLabel}</span>
                </button>
              ))}
            </div>}
          </div>;
        }

        if (block.kind === 'code') {
          return <div key={idx} className="kos-codeblock live-md-clickable" onClick={() => !disabled && setActiveBlock(idx)}>
            <div className="kos-codeblock-head">
              <span>{block.lang}</span>
              <button type="button" className="kos-codeblock-copy" onClick={event => {
                event.stopPropagation();
                void navigator.clipboard?.writeText(block.code).catch(() => undefined);
              }}>{t('copy') || '复制'}</button>
            </div>
            <pre><code>{block.code}</code></pre>
          </div>;
        }

        if (block.kind === 'table') {
          const [head, ...bodyRows] = block.rows;
          return <div key={idx} className="live-md-table-wrap live-md-clickable" onClick={() => !disabled && setActiveBlock(idx)}>
            <table className="kos-table">
              {head && <thead><tr>{head.map((cell, ci) => <th key={ci}>{renderInline(cell, onOpenLink, resolveLink, handleHoverLink, handleLeaveLink)}</th>)}</tr></thead>}
              <tbody>{bodyRows.map((row, ri) => <tr key={ri}>{row.map((cell, ci) => <td key={ci}>{renderInline(cell, onOpenLink, resolveLink, handleHoverLink, handleLeaveLink)}</td>)}</tr>)}</tbody>
            </table>
          </div>;
        }

        const text = block.text;
        if (!text.trim()) {
          return <div key={idx} className="live-md-blank live-md-clickable" onClick={() => !disabled && setActiveBlock(idx)}>
            {idx === 0 && blocks.length === 1 && <span className="live-md-placeholder">{placeholder ?? '开始写作，输入 [[ 插入双向链接…'}</span>}
          </div>;
        }

        const hMatch = text.match(/^(#{1,4})\s+(.*)$/);
        if (hMatch) {
          const lvl = hMatch[1].length;
          return <div key={idx} className={`live-md-heading is-h${lvl} live-md-clickable`} onClick={() => !disabled && setActiveBlock(idx)}>
            {renderInline(hMatch[2], onOpenLink, resolveLink, handleHoverLink, handleLeaveLink)}
          </div>;
        }

        const taskMatch = text.match(/^(\s*)-\s+\[([ xX])\]\s+(.*)$/);
        if (taskMatch) {
          const checked = taskMatch[2].toLowerCase() === 'x';
          return <div key={idx} className={`live-md-task${checked ? ' is-done' : ''} live-md-clickable`} onClick={() => !disabled && setActiveBlock(idx)}>
            <button type="button" role="checkbox" aria-checked={checked} className={`live-md-check${checked ? ' is-checked' : ''}`}
              onClick={event => { event.stopPropagation(); toggleCheckbox(block.startLine); }}>
              {checked ? '✓' : ''}
            </button>
            <span className="live-md-task-text">{renderInline(taskMatch[3], onOpenLink, resolveLink, handleHoverLink, handleLeaveLink)}</span>
          </div>;
        }

        const calloutMatch = text.match(/^>\s*\[!(\w+)\]\s*(.*)$/);
        if (calloutMatch) {
          return <div key={idx} className="live-md-callout live-md-clickable" onClick={() => !disabled && setActiveBlock(idx)}>
            <span className="live-md-callout-title">{calloutMatch[2] || calloutMatch[1]}</span>
          </div>;
        }

        const quoteMatch = text.match(/^>\s?(.*)$/);
        if (quoteMatch) {
          return <blockquote key={idx} className="live-md-quote live-md-clickable" onClick={() => !disabled && setActiveBlock(idx)}>
            {renderInline(quoteMatch[1], onOpenLink, resolveLink, handleHoverLink, handleLeaveLink)}
          </blockquote>;
        }

        const bulletMatch = text.match(/^(\s*)[-*+]\s+(.*)$/);
        if (bulletMatch) {
          return <div key={idx} className="live-md-bullet live-md-clickable" onClick={() => !disabled && setActiveBlock(idx)}>
            <span className="live-md-bullet-dot" aria-hidden="true">•</span>
            <span>{renderInline(bulletMatch[2], onOpenLink, resolveLink, handleHoverLink, handleLeaveLink)}</span>
          </div>;
        }

        return <p key={idx} className="live-md-paragraph live-md-clickable" onClick={() => !disabled && setActiveBlock(idx)}>
          {renderInline(text, onOpenLink, resolveLink, handleHoverLink, handleLeaveLink)}
        </p>;
      })}
    </div>

    {hoverPreview && <div className="kos-link-hover-card" role="tooltip" style={{ left: hoverPreview.x, top: hoverPreview.y }}>
      <strong>{hoverPreview.label}</strong>
      {hoverPreview.target ? (
        <p>{hoverPreview.target.excerpt.replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, p: string, a?: string) => stripWikiBrackets(p, a)).replace(/[#*_>`]/g, '').trim().slice(0, 140) || hoverPreview.target.path}</p>
      ) : (
        <p>{t('linkUnresolvedHint')}</p>
      )}
    </div>}

    {/* Touch / mobile single-hand Markdown accessory bar (matches 12-ios-editor.html) */}
    {!compact && !disabled && <div className="live-md-mobile-bar" role="toolbar" aria-label="Markdown 快捷格式">
      <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => applySnippet('heading')}>H</button>
      <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => applySnippet('bold')}><strong>B</strong></button>
      <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => applySnippet('wikilink')}>双链</button>
      <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => applySnippet('checkbox')}>☑</button>
      <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => applySnippet('code')}>&lt;/&gt;</button>
      <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => applySnippet('quote')}>引用</button>
      <button type="button" className="live-md-mobile-dismiss" onMouseDown={e => e.preventDefault()} onClick={() => applySnippet('dismiss')}>⌄</button>
    </div>}
  </div>;
}
