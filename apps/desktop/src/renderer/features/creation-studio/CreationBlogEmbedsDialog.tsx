import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Code2, Copy, LayoutGrid, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import type { VaultSummary } from '@umeda/device-link';
import type {
  BlogEmbed,
  BlogWhiteboardEmbed,
  BlogWidgetEmbed,
} from '@umeda/maker-shared/blog-studio';
import { WINDOW_DRAG_STYLE, WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { toast } from '@/lib/toast';
import { BlogSandboxWebview } from './BlogSandboxWebview';
import {
  exportKosWhiteboardEmbed,
  listAvailableKosWhiteboards,
  type KosWhiteboardOption,
} from './kosWhiteboardSnapshot';

interface CreationBlogEmbedsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  embeds: BlogEmbed[];
  onChangeEmbeds: (next: BlogEmbed[]) => void;
  onInsertMdxTag: (tagSnippet: string) => void;
}

const STARTER_WIDGET_HTML = `<div style="padding:20px;font-family:system-ui,sans-serif;">
  <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
    <strong>交互式演示组件</strong>
    <span id="val" style="font-variant-numeric:tabular-nums;font-weight:600;">50</span>
  </div>
  <input id="slider" type="range" min="0" max="100" value="50" style="width:100%;" />
  <div id="bar" style="margin-top:12px;height:10px;border-radius:999px;background:var(--widget-border,#e5e7eb);overflow:hidden;">
    <div id="fill" style="height:100%;width:50%;background:currentColor;transition:width .15s;"></div>
  </div>
</div>
<script>
  const s = document.getElementById('slider');
  const v = document.getElementById('val');
  const f = document.getElementById('fill');
  s.addEventListener('input', () => { v.textContent = s.value; f.style.width = s.value + '%'; });
</script>`;

export function CreationBlogEmbedsDialog({
  open,
  onOpenChange,
  embeds,
  onChangeEmbeds,
  onInsertMdxTag,
}: CreationBlogEmbedsDialogProps) {
  const [tab, setTab] = useState<'whiteboard' | 'widget'>('whiteboard');

  // KOS Whiteboards state
  const [boards, setBoards] = useState<KosWhiteboardOption[]>([]);
  const [filesByVault, setFilesByVault] = useState<Record<string, VaultSummary[]>>({});
  const [loadingBoards, setLoadingBoards] = useState(false);
  const [exportingKey, setExportingKey] = useState<string | null>(null);

  // Widget editor state
  const [editingWidgetId, setEditingWidgetId] = useState<string | null>(null);
  const [widgetId, setWidgetId] = useState('');
  const [widgetTitle, setWidgetTitle] = useState('');
  const [widgetHeight, setWidgetHeight] = useState('380');
  const [widgetHtml, setWidgetHtml] = useState(STARTER_WIDGET_HTML);
  const [debouncedPreviewHtml, setDebouncedPreviewHtml] = useState(STARTER_WIDGET_HTML);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedPreviewHtml(widgetHtml), 250);
    return () => window.clearTimeout(timer);
  }, [widgetHtml]);

  useEffect(() => {
    if (!open || tab !== 'whiteboard') return;
    let alive = true;
    setLoadingBoards(true);
    void listAvailableKosWhiteboards()
      .then((res) => {
        if (!alive) return;
        setBoards(res.boards);
        setFilesByVault(res.filesByVault);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLoadingBoards(false);
      });
    return () => { alive = false; };
  }, [open, tab]);

  const whiteboardEmbeds = embeds.filter((e): e is BlogWhiteboardEmbed => e.kind === 'whiteboard');
  const widgetEmbeds = embeds.filter((e): e is BlogWidgetEmbed => e.kind === 'widget');

  const handleInsertKosBoard = async (board: KosWhiteboardOption, existing?: BlogWhiteboardEmbed) => {
    const key = `${board.vaultId}:${board.file.path}`;
    setExportingKey(key);
    try {
      const exported = await exportKosWhiteboardEmbed(board, filesByVault[board.vaultId] ?? [], {
        existingId: existing?.id,
        existingVersion: existing?.version,
      });
      const next = existing
        ? embeds.map((e) => (e.id === existing.id ? exported : e))
        : [...embeds.filter((e) => e.id !== exported.id), exported];
      onChangeEmbeds(next);
      if (!existing) {
        onInsertMdxTag(
          `<KosWhiteboard id=${JSON.stringify(exported.id)} title=${JSON.stringify(exported.title || board.title)} height={${exported.height ?? 520}} />`,
        );
        toast.success(`已冻结白板快照「${board.title}」并插入正文（与 KOS 数据完全隔离）`);
      } else {
        toast.success(`已从 KOS 手动更新白板快照「${board.title}」（v${exported.version}）`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '导出 KOS 白板快照失败');
    } finally {
      setExportingKey(null);
    }
  };

  const handleStartNewWidget = () => {
    const id = `widget_${Date.now().toString(36).slice(-5)}`;
    setEditingWidgetId(null);
    setWidgetId(id);
    setWidgetTitle('新交互组件');
    setWidgetHeight('380');
    setWidgetHtml(STARTER_WIDGET_HTML);
  };

  const handleSelectWidget = (w: BlogWidgetEmbed) => {
    setEditingWidgetId(w.id);
    setWidgetId(w.id);
    setWidgetTitle(w.title || w.id);
    setWidgetHeight(String(w.height ?? 420));
    setWidgetHtml(w.bundle_html || w.source_code || '');
  };

  const handleSaveWidget = (alsoInsertTag: boolean) => {
    const id = widgetId.trim().replace(/[^a-zA-Z0-9_-]+/g, '-');
    if (!id) {
      toast.error('请填写合法的组件 ID（字母/数字/连字符/下划线）');
      return;
    }
    if (!widgetHtml.trim()) {
      toast.error('组件 HTML/JS 代码不能为空');
      return;
    }
    const existing = widgetEmbeds.find((w) => w.id === (editingWidgetId ?? id));
    const parsedHeight = Math.max(160, Math.min(1600, Number(widgetHeight) || 380));
    const nextWidget: BlogWidgetEmbed = {
      id,
      kind: 'widget',
      title: widgetTitle.trim() || id,
      height: parsedHeight,
      version: (existing?.version ?? 0) + 1,
      bundle_html: widgetHtml,
      updated_at: Date.now(),
    };
    const next = existing
      ? embeds.map((e) => (e.id === existing.id ? nextWidget : e))
      : [...embeds.filter((e) => e.id !== id), nextWidget];
    onChangeEmbeds(next);
    setEditingWidgetId(id);
    if (alsoInsertTag) {
      onInsertMdxTag(
        `<ArticleWidget id=${JSON.stringify(id)} title=${JSON.stringify(nextWidget.title || id)} height={${parsedHeight}} />`,
      );
      toast.success(`已保存交互组件「${nextWidget.title}」并插入正文`);
    } else {
      toast.success(`已保存交互组件「${nextWidget.title}」（v${nextWidget.version}）`);
    }
  };

  const handleRemoveEmbed = (id: string) => {
    onChangeEmbeds(embeds.filter((e) => e.id !== id));
    if (editingWidgetId === id) setEditingWidgetId(null);
    toast.success('已从文章嵌入物列表移除（请同步删除正文中的对应标签）');
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-[10000]" style={WINDOW_DRAG_STYLE}>
          <Dialog.Content
            className="modal-panel fixed inset-0 z-[10000] m-auto flex h-[86vh] w-full max-w-[940px] flex-col p-5 focus:outline-none"
            style={WINDOW_NO_DRAG_STYLE}
          >
            <div className="mb-4 flex items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <Dialog.Title className="text-16 font-semibold text-[var(--text-primary)]">
                  文章嵌入物（白板快照 & 交互组件）
                </Dialog.Title>
                <SegmentedControl
                  aria-label="嵌入物类型"
                  value={tab}
                  height={28}
                  optionHeight={24}
                  onValueChange={(v) => setTab(v as 'whiteboard' | 'widget')}
                  options={[
                    { value: 'whiteboard', label: `KOS 白板快照 (${whiteboardEmbeds.length})` },
                    { value: 'widget', label: `交互组件 (${widgetEmbeds.length})` },
                  ]}
                />
              </div>
              <Button
                size="sm"
                variant="secondary"
                tone="quiet"
                compact
                aria-label="关闭"
                className="w-7 px-0"
                onClick={() => onOpenChange(false)}
              >
                <X size={15} aria-hidden="true" />
              </Button>
            </div>

            {tab === 'whiteboard' ? (
              <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-hidden md:grid-cols-2">
                {/* Left: Pick from KOS Whiteboards */}
                <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)]">
                  <div className="border-b border-[var(--border-default)] px-3.5 py-2.5">
                    <div className="text-12 font-semibold text-[var(--text-primary)]">从 KOS 选择白板</div>
                    <p className="mt-0.5 text-11 text-[var(--text-secondary)]">
                      插入时会一次性冻结为脱敏只读快照（剥离私有路径），后续 KOS 内修改不会影响文章。
                    </p>
                  </div>
                  <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
                    {loadingBoards ? (
                      <div className="py-10 text-center text-12 text-[var(--text-tertiary)]">正在读取 KOS 白板…</div>
                    ) : boards.length === 0 ? (
                      <div className="py-10 text-center text-12 text-[var(--text-tertiary)]">
                        未在 KOS 资料库中找到白板（.canvas）
                      </div>
                    ) : (
                      <ul className="flex flex-col gap-1.5">
                        {boards.map((board) => {
                          const key = `${board.vaultId}:${board.file.path}`;
                          const busy = exportingKey === key;
                          return (
                            <li
                              key={key}
                              className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface)] px-3 py-2"
                            >
                              <div className="min-w-0">
                                <div className="truncate text-13 font-medium text-[var(--text-primary)]">
                                  {board.title}
                                </div>
                                <div className="text-11 text-[var(--text-tertiary)]">{board.vaultName}</div>
                              </div>
                              <Button
                                size="xs"
                                compact
                                disabled={busy}
                                onClick={() => { void handleInsertKosBoard(board); }}
                              >
                                <LayoutGrid size={11} aria-hidden="true" />
                                {busy ? '冻结中…' : '插入快照'}
                              </Button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>

                {/* Right: Embedded Whiteboards in this Article */}
                <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)]">
                  <div className="border-b border-[var(--border-default)] px-3.5 py-2.5">
                    <div className="text-12 font-semibold text-[var(--text-primary)]">
                      本文已嵌入的白板快照 ({whiteboardEmbeds.length})
                    </div>
                    <p className="mt-0.5 text-11 text-[var(--text-secondary)]">
                      数据完全随文章发布，与 KOS 不互通；如需同步新版，可手动点刷新快照。
                    </p>
                  </div>
                  <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
                    {whiteboardEmbeds.length === 0 ? (
                      <div className="py-10 text-center text-12 text-[var(--text-tertiary)]">
                        本文暂未嵌入白板快照
                      </div>
                    ) : (
                      <ul className="flex flex-col gap-2">
                        {whiteboardEmbeds.map((wb) => {
                          const matchedSource = boards.find((b) => b.title === wb.source_board_label);
                          const tagSnippet = `<KosWhiteboard id=${JSON.stringify(wb.id)} title=${JSON.stringify(wb.title || wb.id)} height={${wb.height ?? 520}} />`;
                          return (
                            <li
                              key={wb.id}
                              className="rounded-lg border border-[var(--border-default)] bg-[var(--surface)] p-3"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="truncate text-13 font-medium text-[var(--text-primary)]">
                                    {wb.title || wb.id}
                                  </div>
                                  <div className="mt-0.5 font-mono text-10 text-[var(--text-tertiary)]">
                                    {wb.id} · v{wb.version} · {wb.snapshot.items.length} 元素 / {wb.snapshot.links.length} 连线
                                  </div>
                                  <div className="mt-0.5 text-10 text-[var(--text-tertiary)]">
                                    冻结于 {new Date(wb.snapshot.exported_at).toLocaleString()}
                                  </div>
                                </div>
                                <Button
                                  size="xs"
                                  variant="secondary"
                                  tone="quiet"
                                  compact
                                  aria-label="删除白板快照"
                                  onClick={() => handleRemoveEmbed(wb.id)}
                                >
                                  <Trash2 size={12} aria-hidden="true" />
                                </Button>
                              </div>
                              <div className="mt-2.5 flex flex-wrap gap-1.5">
                                <Button
                                  size="xs"
                                  variant="secondary"
                                  compact
                                  onClick={() => {
                                    onInsertMdxTag(tagSnippet);
                                    toast.success('已插入白板标签到正文');
                                  }}
                                >
                                  <Copy size={11} aria-hidden="true" /> 插入标签
                                </Button>
                                {matchedSource && (
                                  <Button
                                    size="xs"
                                    variant="secondary"
                                    compact
                                    onClick={() => { void handleInsertKosBoard(matchedSource, wb); }}
                                  >
                                    <RefreshCw size={11} aria-hidden="true" /> 重新拉取 KOS 快照
                                  </Button>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              /* Interactive Article Widget Studio */
              <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-hidden lg:grid-cols-12">
                {/* Left: Widget list + editor */}
                <div className="flex min-h-0 flex-col gap-2.5 overflow-hidden lg:col-span-6">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-12 font-semibold text-[var(--text-primary)]">
                      本文交互组件（支持 Agent 通过 MCP 直接写入）
                    </span>
                    <Button size="xs" variant="secondary" compact onClick={handleStartNewWidget}>
                      <Plus size={11} aria-hidden="true" /> 新建组件
                    </Button>
                  </div>

                  {widgetEmbeds.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {widgetEmbeds.map((w) => (
                        <div
                          key={w.id}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-11 ${
                            editingWidgetId === w.id
                              ? 'border-[var(--text-primary)] bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                              : 'border-[var(--border-default)] bg-[var(--surface-elevated)] text-[var(--text-secondary)]'
                          }`}
                        >
                          <button type="button" onClick={() => handleSelectWidget(w)} className="inline-flex items-center gap-1">
                            <Code2 size={11} aria-hidden="true" />
                            <span>{w.title || w.id}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveEmbed(w.id)}
                            className="ml-0.5 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                            aria-label={`删除 ${w.id}`}
                          >
                            <X size={10} aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2">
                    <Input size="sm" value={widgetId} onChange={setWidgetId} placeholder="组件 ID（如 attention-demo）" />
                    <Input size="sm" value={widgetTitle} onChange={setWidgetTitle} placeholder="组件标题" />
                    <Input size="sm" value={widgetHeight} onChange={setWidgetHeight} placeholder="默认高度 (px)" />
                  </div>

                  <div className="min-h-0 flex-1 overflow-hidden">
                    <Textarea
                      rows={12}
                      value={widgetHtml}
                      onChange={setWidgetHtml}
                      placeholder="粘贴或编写自包含 HTML + CSS + JS 交互组件代码…"
                      className="h-full font-mono text-12"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-2">
                    <Button size="xs" variant="secondary" compact onClick={() => handleSaveWidget(false)}>
                      仅保存组件
                    </Button>
                    <Button size="xs" compact onClick={() => handleSaveWidget(true)}>
                      保存并插入 &lt;ArticleWidget /&gt;
                    </Button>
                  </div>
                </div>

                {/* Right: Instant Local Sandbox Preview */}
                <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] lg:col-span-6">
                  <div className="border-b border-[var(--border-default)] px-3.5 py-2 text-12 font-semibold text-[var(--text-primary)]">
                    本地沙箱实时预览（无需联网即可测试交互）
                  </div>
                  <BlogSandboxWebview
                    title={widgetTitle || 'Widget preview'}
                    html={debouncedPreviewHtml}
                    className="flex min-h-0 w-full flex-1 bg-[var(--surface)]"
                  />
                </div>
              </div>
            )}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
