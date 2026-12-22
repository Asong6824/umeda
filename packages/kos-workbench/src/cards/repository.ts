import type { VaultSummary } from '@umeda/device-link';
import { displayTitle, EDIT_MAX_BYTES, parseMetadata, parseWikilinkTarget, patchMarkdown, resolveReference, splitMarkdown } from '../documents';
import { uniqueId } from '../library/ports';
import { REVIEWS_ROOT, isSystemPath } from '../library/paths';
import type { LibraryModel } from '../library/model';
import { encodeText } from '../library/encoding';
import { t } from '../messages';
import { backlinkGroupsFrom, extractOutgoingLinks, findUnlinkedMentions, linkSearchTerms, replaceMentionWithWikilink, wikilinkLabel, type BacklinkGroup, type OutgoingLinksResult, type UnlinkedMention } from './links';
import { appendResourceEntry, findResourceNote, HUMAN_SECTION, linkSplitCard, parseResourceEntries, resourceNotePath, resourceNoteSource } from './resourceNote';
import { cardRef, contentDigest, isCanvasPath, resolveCard, needsReview, parseWhiteboard, readBoardText, serializeCanvas, type Whiteboard } from './model';

/** Domain operations reuse the existing durable queue and file protocol on both hosts. */
export class CardRepository {
  constructor(readonly library: LibraryModel, readonly vaultId: string) {}
  private pendingCreateId(path: string): string | undefined {
    return this.library.getSnapshot().pending.find(
      edit => edit.vaultId === this.vaultId && edit.path === path && edit.baseRevision === 0,
    )?.id;
  }
  async createNote(title: string, body = '', extra: Record<string, unknown> = {}) {
    const id = uniqueId(), path = `cards/${id}.md`;
    await this.library.saveText(this.vaultId, path, patchMarkdown('', { ...extra, type: 'card', card_id: id, title, generated_by: extra.generated_by ?? 'human' }, `\n${body}\n`), 0);
    return this.library.files(this.vaultId).find(file => file.path === path)!;
  }
  async saveExcerpt(source: VaultSummary, quote: string, location: string, label: string, note: string, annotationId?: string) {
    const text = quote.trim();
    if (!text) throw new Error('EXCERPT_EMPTY');
    const ref = cardRef(source);
    const id = annotationId ? 'excerpt-' + contentDigest(JSON.stringify([ref.id, annotationId])) : uniqueId();
    const path = 'cards/' + id + '.md';
    const existing = this.library.files(this.vaultId).find(file => !file.deleted && cardRef(file).id === 'card:' + id);
    if (existing) return existing;
    const body = text.split('\n').map(line => '> ' + line).join('\n') + (note.trim() ? '\n\n' + note.trim() : '');
    const line = text.replace(/\s+/g, ' ');
    const title = line.length > 96 ? line.slice(0, 96) + '…' : line;
    const document = patchMarkdown('', { type: 'card', card_kind: 'excerpt', card_id: id,
      generated_by: 'human', title, source_card: ref, source_location: location, source_label: label }, '\n' + body + '\n');
    await this.library.saveText(this.vaultId, path, document, 0);
    return this.library.files(this.vaultId).find(file => file.path === path)!;
  }
  /** Legacy resource-note persistence retained for compatibility. */
  async addHighlight(source: VaultSummary, quote: string, location: string, label: string, note: string, entryId?: string) {
    if (entryId && !/^[A-Za-z0-9-]{1,40}$/.test(entryId)) throw new Error('RESOURCE_ENTRY_INVALID');
    const quoted = `> ${quote.trim().replace(/\n/g, '\n> ')}${note.trim() ? `\n\n${note.trim()}` : ''}`;
    const existing = findResourceNote(source, this.library.files(this.vaultId));
    const createId = existing?.revision === 0 ? this.pendingCreateId(existing.path) : undefined;
    const base = existing ? await this.readCurrentText(existing) : patchMarkdown('', {
      type: 'card', card_id: uniqueId(), card_kind: 'resource-note', title: `${displayTitle(source)} · 资料笔记`,
      generated_by: 'human', source_card: cardRef(source),
    }, `\n# ${displayTitle(source)}\n`);
    const prior = entryId ? parseResourceEntries(base).find(entry => entry.id === entryId) : undefined;
    if (prior && existing) {
      if (prior.text !== quoted || (prior.location ?? '') !== location || (prior.label ?? '') !== label) throw new Error('RESOURCE_ENTRY_CHANGED');
      return { id: prior.id, file: existing };
    }
    const { id, text } = appendResourceEntry(base, { ...(entryId ? { id: entryId } : {}), by: 'human', section: HUMAN_SECTION, text: quoted, ...(location ? { location } : {}), ...(label ? { label } : {}) });
    const path = existing?.path ?? resourceNotePath(source);
    const revision = existing ? (existing.revision === 0 ? this.library.files(this.vaultId).find(item => item.path === path)?.revision ?? 0 : existing.revision) : 0;
    const fromEditId = existing && revision === 0 ? (createId ?? this.pendingCreateId(path)) : undefined;
    await this.library.saveText(this.vaultId, path, text, revision, fromEditId ? { fromEditId } : undefined);
    return { id, file: this.library.files(this.vaultId).find(item => item.path === path)! };
  }
  /** Copies chosen entries into a new card with their source and position; the note keeps the text and links to it. */
  async splitEntries(noteFile: VaultSummary, ids: string[], title: string) {
    const text = await this.readCurrentText(noteFile), chosen = parseResourceEntries(text).filter(entry => ids.includes(entry.id));
    if (!chosen.length || !title.trim()) throw new Error('RESOURCE_SPLIT_EMPTY');
    const source = resourceNoteSource(text), first = chosen[0];
    const body = chosen.map(entry => `${entry.text}${entry.label ? `\n\n— ${entry.label}` : ''}`).join('\n\n');
    const card = await this.createNote(title.trim(), body, {
      ...(source ? { source_card: source } : {}), source_note: cardRef(noteFile), source_blocks: chosen.map(entry => entry.id),
      ...(first.location ? { source_location: first.location } : {}), ...(first.label ? { source_label: first.label } : {}),
      // A split of AI breakdown is still AI prose and goes through review once.
      ...(chosen.some(entry => entry.by === 'ai') ? { generated_by: chosen.every(entry => entry.by === 'ai') ? 'ai' : 'mixed' } : {}),
    });
    const latest = this.library.files(this.vaultId).find(item => item.path === noteFile.path && !item.deleted) ?? noteFile;
    await this.library.saveText(this.vaultId, latest.path, linkSplitCard(await this.readCurrentText(latest), chosen.map(entry => entry.id), { path: card.path, title: title.trim() }), latest.revision);
    return card;
  }
  /**
   * Cards that link here, using the full local link index (including frontmatter,
   * embeds, historical aliases, and multi-occurrence snippets). Coverage is returned honestly.
   */
  async backlinks(target: VaultSummary): Promise<{
    groups: BacklinkGroup[];
    links: Array<{ file: VaultSummary; snippet: string }>;
    totalOccurrences: number;
    covered: number;
    total: number;
    more: boolean;
  }> {
    const files = this.library.files(this.vaultId);
    const fileByPath = new Map(files.map(file => [file.path, file]));
    const index = await this.library.linkIndex(this.vaultId);
    const matchingDocs = index.documents.filter(doc =>
      doc.path !== target.path
      && doc.links.some(link => resolveReference(link.reference, doc.path, files)?.path === target.path),
    );
    const candidates: Array<{ file: VaultSummary; text: string }> = [];
    for (const doc of matchingDocs.slice(0, 200)) {
      const file = fileByPath.get(doc.path);
      if (!file || file.deleted) continue;
      if (doc.source === 'excerpt') {
        const fallback = file.frontmatter ? `---\n${file.frontmatter}\n---\n${file.excerpt}` : file.excerpt;
        candidates.push({ file, text: fallback });
        continue;
      }
      try {
        candidates.push({ file, text: await this.readCurrentText(file) });
      } catch {
        const fallback = file.frontmatter ? `---\n${file.frontmatter}\n---\n${file.excerpt}` : file.excerpt;
        candidates.push({ file, text: fallback });
      }
    }
    const groups = backlinkGroupsFrom(target, candidates, files);
    const totalOccurrences = groups.reduce((sum, group) => sum + group.occurrences.length, 0);
    return {
      groups,
      links: groups.map(({ file, snippet }) => ({ file, snippet })),
      totalOccurrences,
      covered: index.covered,
      total: index.total,
      more: matchingDocs.length > 200,
    };
  }
  /** Find plain-text mentions of the target's title across local documents that are not yet wikilinks. */
  async unlinkedMentions(target: VaultSummary): Promise<{
    mentions: UnlinkedMention[];
    covered: number;
    total: number;
    more: boolean;
  }> {
    const terms = linkSearchTerms(target);
    if (!terms.length) return { mentions: [], covered: 0, total: 0, more: false };
    const candidateFiles = new Map<string, VaultSummary>();
    let covered = 0, total = 0, more = false;
    for (const term of terms.slice(0, 3)) {
      const found = await this.library.search(this.vaultId, term.slice(0, 200));
      covered = Math.max(covered, found.covered);
      total = Math.max(total, found.total);
      if (found.more) more = true;
      for (const hit of found.hits) {
        if (!/\.md$/i.test(hit.file.path) || hit.file.path === target.path || hit.file.deleted || isSystemPath(hit.file.path)) continue;
        candidateFiles.set(hit.file.path, hit.file);
      }
    }
    const candidates: Array<{ file: VaultSummary; text: string }> = [];
    for (const file of [...candidateFiles.values()].slice(0, 80)) {
      try { candidates.push({ file, text: await this.readCurrentText(file) }); } catch { /* Unreadable now; skip safely. */ }
    }
    return {
      mentions: findUnlinkedMentions(target, candidates),
      covered,
      total,
      more: more || candidateFiles.size > 80,
    };
  }
  /** Explicitly convert one verified plain-text mention into a wikilink through the durable edit queue. */
  async linkMention(sourceFile: VaultSummary, mention: Pick<UnlinkedMention, 'docStart' | 'docEnd' | 'term'>, target: VaultSummary): Promise<void> {
    const latest = this.library.files(this.vaultId).find(item => item.path === sourceFile.path && !item.deleted) ?? sourceFile;
    const text = await this.readCurrentText(latest);
    const updated = replaceMentionWithWikilink(text, mention.docStart, mention.docEnd, mention.term, target);
    await this.saveEdit(latest, latest.revision, updated);
  }
  /** Resolved and unresolved outgoing wikilinks from a Markdown document. */
  async outgoingLinks(sourceFile: VaultSummary, preloadedText?: string): Promise<OutgoingLinksResult> {
    if (!/\.md$/i.test(sourceFile.path)) return { resolved: [], unresolved: [] };
    const text = preloadedText ?? await this.readCurrentText(sourceFile);
    return extractOutgoingLinks(sourceFile, text, this.library.files(this.vaultId));
  }
  /** Create a new note card from an unresolved wikilink or Ghost graph node. */
  async createLinkedNote(reference: string, label?: string): Promise<VaultSummary> {
    const files = this.library.files(this.vaultId);
    const existing = resolveReference(reference, '', files);
    if (existing) return existing;
    const parsed = parseWikilinkTarget(reference);
    const title = (label?.trim() || wikilinkLabel(parsed.path || reference)).slice(0, 160);
    return this.createNote(title || '未命名笔记', '');
  }
  /** JSON Canvas file named after the board, so Obsidian and other canvas tools show the same title. */
  async createBoard(title: string) {
    const base = boardFileName(title);
    // Keep names in Trash reserved so a new board cannot replace a recoverable one.
    const trash = this.library.getSnapshot().catalog.trash?.[this.vaultId] ?? [];
    const taken = new Set([...this.library.files(this.vaultId), ...trash].map(file => file.path.toLocaleLowerCase()));
    let path = `whiteboards/${base}.canvas`;
    for (let index = 2; taken.has(path.toLocaleLowerCase()); index++) path = `whiteboards/${base} ${index}.canvas`;
    await this.library.saveText(this.vaultId, path, serializeCanvas({ version: 1, items: [], links: [] }), 0);
    return this.library.files(this.vaultId).find(file => file.path === path)!;
  }
  /**
   * Canvas boards are named by their file, while legacy Markdown boards keep the
   * display title in frontmatter. Rename exactly one of those sources so the
   * sidebar and other canvas tools never disagree about the board name.
   */
  async renameBoard(file: VaultSummary, title: string) {
    const name = normalizedBoardName(title);
    if (!name) throw new Error('WHITEBOARD_NAME_INVALID');
    const current = this.library.files(this.vaultId).find(item => !item.deleted && (file.documentId ? item.documentId === file.documentId : item.path === file.path));
    if (!current) throw Object.assign(new Error('WHITEBOARD_NOT_FOUND'), { status: 404 });
    if (isCanvasPath(current.path)) {
      const extension = current.path.slice(current.path.lastIndexOf('.'));
      const directory = current.path.slice(0, current.path.lastIndexOf('/') + 1);
      const to = `${directory}${name}${extension}`;
      if (to !== current.path) await this.library.move(this.vaultId, current.path, to, current.revision);
      return this.library.files(this.vaultId).find(item => !item.deleted && (current.documentId ? item.documentId === current.documentId : item.path === to)) ?? { ...current, path: to };
    }
    const text = await this.readCurrentText(current);
    await this.library.saveText(this.vaultId, current.path, patchMarkdown(text, { title: name }), current.revision);
    return this.library.files(this.vaultId).find(item => !item.deleted && item.path === current.path) ?? current;
  }
  async readCurrentText(file: VaultSummary) {
    const latest = () => this.library.files(this.vaultId).find(item => item.path === file.path && !item.deleted) ?? file;
    try { return await this.library.readText(this.vaultId, file.revision === 0 ? latest() : file); }
    catch (error) {
      // A just-created file can be acknowledged between the view snapshot and the
      // host read. Refresh once to replace the revision-zero descriptor, never an
      // empty fallback or an unbounded retry. Offline pending content reads directly.
      if (file.revision !== 0) throw error;
      await this.library.refresh();
      const current = latest();
      if (current.revision === 0) throw error;
      return this.library.readText(this.vaultId, current);
    }
  }
  async readBoard(file: VaultSummary) {
    const latest = this.library.files(this.vaultId).find(item => item.path === file.path && !item.deleted) ?? file;
    return readBoardText(latest.path, await this.readCurrentText(latest));
  }
  async saveBoard(file: VaultSummary, board: Whiteboard) {
    const latest = this.library.files(this.vaultId).find(item => item.path === file.path && !item.deleted);
    if (!latest) throw new Error('WHITEBOARD_NOT_FOUND');
    const createId = latest.revision === 0 ? this.pendingCreateId(latest.path) : undefined;
    const text = await this.readCurrentText(latest);
    // Validate before writing, never repair malformed/future data by replacing it with an empty board.
    readBoardText(latest.path, text);
    // Card paths follow moves made in Umeda, so canvas tools keep opening the right file.
    const files = this.library.files(this.vaultId);
    const resolved = { ...board, items: board.items.map(item => { const target = item.card && resolveCard(item.card, files); return target && item.card && target.path !== item.card.path ? { ...item, card: { ...item.card, path: target.path } } : item; }) };
    const next = isCanvasPath(latest.path) ? serializeCanvas(resolved) : patchMarkdown(text, {}, JSON.stringify(resolved));
    readBoardText(latest.path, next);
    const current = this.library.files(this.vaultId).find(item => item.path === latest.path && !item.deleted);
    const base = latest.revision === 0 ? (current?.revision ?? 0) : latest.revision;
    const fromEditId = base === 0 ? (createId ?? this.pendingCreateId(latest.path)) : undefined;
    await this.library.saveText(this.vaultId, latest.path, next, base, fromEditId ? { fromEditId } : undefined);
  }
  /** An owner's explicit edit also accepts that exact prose, wherever it was edited. */
  async saveEdit(file: VaultSummary, baseRevision: number, text: string) {
    if (encodeText(text).length > EDIT_MAX_BYTES) throw new Error(t('textTooLarge'));
    if (!file.path.endsWith('.md')) { await this.library.saveText(this.vaultId, file.path, text, baseRevision); return text; }
    parseMetadata(splitMarkdown(text).frontmatter);
    if (needsReview(text)) return this.review({ ...file, revision: baseRevision }, text);
    await this.library.saveText(this.vaultId, file.path, text, baseRevision);
    return text;
  }
  async review(file: VaultSummary, text: string) {
    const digest = contentDigest(text);
    const snapshotPath = `${REVIEWS_ROOT}${contentDigest(cardRef(file).id)}-${digest}.md`;
    const existing = this.library.files(this.vaultId).find(item => item.path === snapshotPath && !item.deleted);
    if (existing) {
      if (contentDigest(await this.readCurrentText(existing)) !== digest) throw new Error('REVIEW_SNAPSHOT_MISMATCH');
    } else {
      await this.library.saveText(this.vaultId, snapshotPath, patchMarkdown('', { type: 'review_snapshot', source_card: cardRef(file) }, splitMarkdown(text).body), 0);
    }
    const createId = file.revision === 0 ? this.pendingCreateId(file.path) : undefined;
    const reviewed = patchMarkdown(text, { kos_reviewed_hash: digest, kos_reviewed_body: snapshotPath, kos_review_pending: false });
    const base = file.revision === 0 ? this.library.files(this.vaultId).find(item => item.path === file.path)?.revision ?? 0 : file.revision;
    const fromEditId = base === 0 ? (createId ?? this.pendingCreateId(file.path)) : undefined;
    await this.library.saveText(this.vaultId, file.path, reviewed, base, fromEditId ? { fromEditId } : undefined);
    return reviewed;
  }
  async reviewBase(text: string) {
    const meta = parseMetadata(splitMarkdown(text).frontmatter);
    if (typeof meta.kos_reviewed_body !== 'string' || !meta.kos_reviewed_body.startsWith(REVIEWS_ROOT)) return null;
    const file = this.library.files(this.vaultId).find(item => item.path === meta.kos_reviewed_body && !item.deleted);
    if (!file) throw new Error('REVIEW_SNAPSHOT_UNAVAILABLE');
    const accepted = await this.readCurrentText(file);
    if (contentDigest(accepted) !== meta.kos_reviewed_hash) throw new Error('REVIEW_SNAPSHOT_MISMATCH');
    return accepted;
  }
  async keepAccepted(file: VaultSummary, text: string) {
    const accepted = await this.reviewBase(text);
    if (!accepted) throw new Error('REVIEW_SNAPSHOT_UNAVAILABLE');
    const restored = patchMarkdown(text, { kos_review_pending: false }, splitMarkdown(accepted).body);
    await this.library.saveText(this.vaultId, file.path, restored, file.revision);
    return restored;
  }
}

/** Board names become one safe path segment; the 80-character cap matches existing board creation. */
function boardFileName(title: string) {
  return normalizedBoardName(title) || 'whiteboard';
}
function normalizedBoardName(title: string) {
  return title.replace(/[\\/:*?"<>|#^[\]\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 80);
}
