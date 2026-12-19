import { memo, type CSSProperties } from 'react';
import type { VaultSummary } from '@cindy/device-link';
import type { LibraryModel } from '../../library/model';
import { metadataOf, resolveCard, reviewPendingHint } from '../../cards/model';
import { displayTitle, EDIT_MAX_BYTES } from '../../documents';
import { t } from '../../messages';
import { CardPreview } from '../../ui/CardPreview';
import { Icon } from '../../ui/Icons';
import { boardColorToken } from '../../ui/whiteboardStyle';
import { nodeVisualHeight, type RoutedEdge, type SceneNode } from '../engine/types';
import { LOD_ZOOM_THRESHOLD } from '../engine/viewport';

const isEditableMarkdown = (file?: VaultSummary) => !!file && /\.(md|txt)$/i.test(file.path) && file.size <= EDIT_MAX_BYTES;

function semanticCardKind(file: VaultSummary): 'resourceCard' | 'excerptCard' | 'noteCard' | 'materialCard' {
  const meta = metadataOf(file);
  if (meta.card_kind === 'resource-note') return 'resourceCard';
  if (meta.card_kind === 'excerpt' || meta.type === 'extract' || typeof meta.source_card === 'object') return 'excerptCard';
  if (/\.(md|txt)$/i.test(file.path) && meta.type !== 'source') return 'noteCard';
  return 'materialCard';
}

function fileFormatBadge(file: VaultSummary): string {
  return /\.(md|txt)$/i.test(file.path) ? '' : file.path.split('.').at(-1)?.toUpperCase() ?? '';
}

function cardSourceInfo(file: VaultSummary, files: VaultSummary[]): { label: string; sourceFile?: VaultSummary } {
  const meta = metadataOf(file);
  const label = typeof meta.source_label === 'string' ? meta.source_label : '';
  const ref = meta.source_card as { id?: unknown; path?: unknown } | undefined;
  const name = typeof ref?.path === 'string' ? ref.path.split('/').at(-1)!.replace(/\.[^.]+$/, '') : '';
  const sourceFile = typeof ref?.id === 'string' && typeof ref?.path === 'string'
    ? resolveCard({ id: ref.id, path: ref.path }, files)
    : undefined;
  return {
    label: name || label ? [name, label].filter(Boolean).join(' · ') : '',
    sourceFile,
  };
}

const RichNodeView = memo(function RichNodeView({
  node,
  file,
  files,
  store,
  vaultId,
  selected,
  editing,
  lodSimple,
  onStartEdit,
  onStopEdit,
  onEditCard,
  onOpenFile,
  onToggleFold,
  onChangeText,
  onChangePreviewPage,
}: {
  node: SceneNode;
  file?: VaultSummary;
  files: VaultSummary[];
  store: LibraryModel;
  vaultId: string;
  selected: boolean;
  editing: boolean;
  lodSimple: boolean;
  onStartEdit(id: string): void;
  onStopEdit(): void;
  onEditCard(file: VaultSummary): void;
  onOpenFile(file: VaultSummary): void;
  onToggleFold(id: string): void;
  onChangeText(id: string, text: string, mergeKey: string): void;
  onChangePreviewPage(id: string, page: number): void;
}) {
  // Pen strokes are rendered purely on Base Canvas.
  if (node.kind === 'pen') return null;

  // Light shapes render on Base Canvas; only mount a DOM textarea while actively editing text.
  if (node.kind === 'shape') {
    if (!editing) return null;
    return (
      <div
        className="hybrid-node hybrid-shape-editor"
        data-node-id={node.id}
        style={{
          left: `${node.x}px`,
          top: `${node.y}px`,
          width: `${node.width}px`,
          height: `${node.height}px`,
          zIndex: node.zIndex,
        }}
        onPointerDown={event => event.stopPropagation()}
      >
        <textarea
          autoFocus
          className="shape-inline-textarea"
          aria-label={t('textElement')}
          placeholder="输入文字…"
          value={node.text ?? ''}
          onChange={event => onChangeText(node.id, event.target.value, `text:${node.id}`)}
          onBlur={onStopEdit}
          onKeyDown={event => {
            if (event.key === 'Escape' || (event.key === 'Enter' && (event.metaKey || event.ctrlKey))) {
              event.preventDefault();
              onStopEdit();
            }
          }}
        />
      </div>
    );
  }

  const h = nodeVisualHeight(node);
  const accent = boardColorToken(node.style.color);

  // Section: background & border are rendered on Base Canvas; DOM mounts only the crisp top title header.
  if (node.kind === 'section') {
    return (
      <div
        className="hybrid-node hybrid-section-header"
        data-node-id={node.id}
        style={{
          left: `${node.x}px`,
          top: `${node.y}px`,
          width: `${node.width}px`,
          zIndex: node.zIndex,
        }}
      >
        <div className="section-head" onPointerDown={event => { if (editing) event.stopPropagation(); }}>
          {editing ? (
            <input
              autoFocus
              className="section-title-input"
              aria-label={t('sectionElement')}
              placeholder={t('sectionElement')}
              value={node.text ?? ''}
              onChange={event => onChangeText(node.id, event.target.value, `sec:${node.id}`)}
              onBlur={onStopEdit}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === 'Escape') {
                  event.preventDefault();
                  onStopEdit();
                }
              }}
            />
          ) : (
            <span
              className={`section-title-label${node.text ? '' : ' is-empty'}`}
              onDoubleClick={event => { event.stopPropagation(); onStartEdit(node.id); }}
            >
              {node.text || t('sectionElement')}
            </span>
          )}
        </div>
      </div>
    );
  }

  const nodeCss: CSSProperties = {
    ...(accent ? { '--node-accent': accent } as CSSProperties : {}),
    ...(node.style.strokeStyle !== 'solid' ? { borderStyle: node.style.strokeStyle } : {}),
    ...(node.style.strokeWidth > 1 ? { borderWidth: `${node.style.strokeWidth}px` } : {}),
    ...(node.style.opacity < 100 ? { opacity: node.style.opacity / 100 } : {}),
  };

  // Sticky note or freeform text node: click selects, double-click enters IME-safe edit mode.
  if (node.kind === 'text' || node.kind === 'sticky') {
    return (
      <div
        className={`hybrid-node${selected ? ' is-selected' : ''}`}
        data-node-id={node.id}
        style={{
          left: `${node.x}px`,
          top: `${node.y}px`,
          width: `${node.width}px`,
          height: `${h}px`,
          zIndex: node.zIndex,
        }}
      >
        <div
          className={`knowledge-node ${node.kind}${editing ? ' editing' : ''}${accent ? ' is-tinted' : ''}`}
          style={nodeCss}
          onDoubleClick={event => { event.stopPropagation(); onStartEdit(node.id); }}
        >
          {editing ? (
            <textarea
              autoFocus
              className="hybrid-editable"
              aria-label={t('textElement')}
              placeholder={node.kind === 'sticky' ? '记下便签…' : t('textElement')}
              value={node.text ?? ''}
              onPointerDown={event => event.stopPropagation()}
              onChange={event => onChangeText(node.id, event.target.value, `text:${node.id}`)}
              onKeyDown={event => {
                if (event.key === 'Escape' || (event.key === 'Enter' && (event.metaKey || event.ctrlKey))) {
                  event.preventDefault();
                  onStopEdit();
                }
              }}
            />
          ) : (
            <div className={`hybrid-text-read${node.text?.trim() ? '' : ' is-placeholder'}`}>
              {node.text?.trim() || (node.kind === 'sticky' ? '双击编辑便签' : '双击写下想法')}
            </div>
          )}
        </div>
      </div>
    );
  }

  // Rich KOS Knowledge Card (Note / Excerpt / Material / AI pending)
  const pending = !!file && reviewPendingHint(file);
  const kindKey = file ? semanticCardKind(file) : null;
  const format = file ? fileFormatBadge(file) : '';
  const sourceInfo = file ? cardSourceInfo(file, files) : { label: '' };
  const semanticClass = kindKey === 'excerptCard' ? ' is-excerpt' : kindKey === 'materialCard' ? ' is-material' : ' is-note';

  return (
    <div
      className={`hybrid-node${selected ? ' is-selected' : ''}`}
      data-node-id={node.id}
      style={{
        left: `${node.x}px`,
        top: `${node.y}px`,
        width: `${node.width}px`,
        height: `${h}px`,
        zIndex: node.zIndex,
      }}
    >
      <div
        className={`knowledge-node card${semanticClass}${node.folded ? ' folded' : ''}${editing ? ' editing' : ''}${pending || (!file && node.aiRequest) ? ' ai' : ''}${accent ? ' is-tinted' : ''}${lodSimple ? ' is-lod' : ''}`}
        style={nodeCss}
      >
        <header>
          <div className="node-meta">
            <span className="meta">
              {pending || (!file && node.aiRequest) ? (
                <><span className="lamp" />{t(pending ? 'aiReviewHint' : 'waitingForAi')}</>
              ) : file && kindKey ? (
                <>{t(kindKey)}{format ? ` · ${format}` : ''}</>
              ) : ''}
            </span>
            {!editing && !lodSimple && (
              <span className="node-hover-actions" onPointerDown={event => event.stopPropagation()}>
                {pending && file && (
                  <button type="button" className="node-review-pill" onClick={() => onOpenFile(file)}>{t('reviewOpen')}</button>
                )}
                {isEditableMarkdown(file) && !pending && file && (
                  <button type="button" aria-label={t('edit')} title={t('edit')} onClick={() => onEditCard(file)}>
                    <Icon name="edit" width={13} height={13} />
                  </button>
                )}
                {file && (
                  <button type="button" aria-label={t('open')} title={t('open')} onClick={() => onOpenFile(file)}>
                    <Icon name="open" width={13} height={13} />
                  </button>
                )}
                <button type="button" aria-label={t(node.folded ? 'expandCard' : 'foldCard')} title={t(node.folded ? 'expandCard' : 'foldCard')} onClick={() => onToggleFold(node.id)}>
                  <Icon name={node.folded ? 'plus' : 'minus'} width={13} height={13} />
                </button>
              </span>
            )}
          </div>
          <strong>{file ? displayTitle(file) : t(node.aiRequest ? 'waitingForAi' : 'missingCard')}</strong>
        </header>

        {!lodSimple && !node.folded && <>
            {!file && node.aiRequest && <p>{t('waitingAiHint')}</p>}
            {file && (
              <div className="hybrid-preview-wrap">
                <CardPreview store={store} vaultId={vaultId} file={file} page={node.previewPage} scrollable={selected} />
              </div>
            )}
            {file && /\.pdf$/i.test(file.path) && (
              <label className="pdf-preview-page" onPointerDown={event => event.stopPropagation()}>
                {t('pagePreview')}
                <input
                  type="number"
                  min="1"
                  aria-label={t('previewPage')}
                  value={node.previewPage ?? 1}
                  onChange={event => {
                    const page = Number(event.target.value);
                    if (Number.isSafeInteger(page) && page > 0) onChangePreviewPage(node.id, page);
                  }}
                />
              </label>
            )}
            {sourceInfo.label && (
              sourceInfo.sourceFile ? (
                <button
                  type="button"
                  className="node-source is-clickable"
                  title={t('openSource')}
                  onPointerDown={event => event.stopPropagation()}
                  onClick={() => onOpenFile(sourceInfo.sourceFile!)}
                >
                  <Icon name="book" width={13} height={13} />
                  <span>{sourceInfo.label}</span>
                </button>
              ) : (
                <div className="node-source">
                  <Icon name="book" width={13} height={13} />
                  <span>{sourceInfo.label}</span>
                </div>
              )
            )}
          </>}
      </div>
    </div>
  );
});

export function RichCardLayer({
  visibleNodes,
  routedEdges,
  files,
  store,
  vaultId,
  selectedNodeIds,
  selectedEdgeId,
  editingNodeId,
  editingEdgeId,
  zoom,
  onStartEditNode,
  onStopEditNode,
  onEditCard,
  onOpenFile,
  onToggleFold,
  onChangeText,
  onChangePreviewPage,
  onSelectEdge,
  onStartEditEdge,
  onChangeEdgeLabel,
  onStopEditEdge,
}: {
  visibleNodes: readonly SceneNode[];
  routedEdges: ReadonlyMap<string, RoutedEdge>;
  files: VaultSummary[];
  store: LibraryModel;
  vaultId: string;
  selectedNodeIds: ReadonlySet<string>;
  selectedEdgeId: string | null;
  editingNodeId: string | null;
  editingEdgeId: string | null;
  zoom: number;
  onStartEditNode(id: string): void;
  onStopEditNode(): void;
  onEditCard(file: VaultSummary): void;
  onOpenFile(file: VaultSummary): void;
  onToggleFold(id: string): void;
  onChangeText(id: string, text: string, mergeKey: string): void;
  onChangePreviewPage(id: string, page: number): void;
  onSelectEdge(id: string): void;
  onStartEditEdge(id: string): void;
  onChangeEdgeLabel(id: string, value: string): void;
  onStopEditEdge(): void;
}) {
  const lodSimple = zoom < LOD_ZOOM_THRESHOLD;

  return <>
    {visibleNodes.map(node => (
      <RichNodeView
        key={node.id}
        node={node}
        file={node.card ? resolveCard(node.card, files) : undefined}
        files={files}
        store={store}
        vaultId={vaultId}
        selected={selectedNodeIds.has(node.id)}
        editing={editingNodeId === node.id}
        lodSimple={lodSimple}
        onStartEdit={onStartEditNode}
        onStopEdit={onStopEditNode}
        onEditCard={onEditCard}
        onOpenFile={onOpenFile}
        onToggleFold={onToggleFold}
        onChangeText={onChangeText}
        onChangePreviewPage={onChangePreviewPage}
      />
    ))}

    {/* Edge labels rendered in world-space DOM so editing supports full IME & crisp typography */}
    {[...routedEdges.values()].map(routed => {
      const { edge, labelPoint } = routed;
      const isEditing = editingEdgeId === edge.id;
      const isSelected = selectedEdgeId === edge.id;
      if (!isEditing && !edge.label) return null;
      return (
        <div
          key={`el:${edge.id}`}
          className="hybrid-edge-label-wrap"
          style={{
            left: `${labelPoint.x}px`,
            top: `${labelPoint.y}px`,
          }}
          onPointerDown={event => {
            event.stopPropagation();
            if (!isEditing) onSelectEdge(edge.id);
          }}
          onDoubleClick={event => {
            event.stopPropagation();
            onStartEditEdge(edge.id);
          }}
        >
          {isEditing ? (
            <input
              autoFocus
              className="edge-inline-input"
              aria-label={t('relationLabel')}
              placeholder={t('relationLabel')}
              value={edge.label ?? ''}
              onChange={event => onChangeEdgeLabel(edge.id, event.target.value)}
              onBlur={onStopEditEdge}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === 'Escape') {
                  event.preventDefault();
                  onStopEditEdge();
                }
              }}
            />
          ) : (
            <span className={`edge-inline-label${isSelected ? ' is-selected' : ''}`}>{edge.label}</span>
          )}
        </div>
      );
    })}
  </>;
}
