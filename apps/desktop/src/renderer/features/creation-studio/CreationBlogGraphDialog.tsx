import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowRight, Plus, Trash2, X } from 'lucide-react';
import type {
  BlogArticleBundle,
  BlogContentGraph,
  BlogRelation,
  BlogRelationType,
  BlogTrail,
} from '@umeda/maker-shared/blog-studio';
import { WINDOW_DRAG_STYLE, WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';
import { requestCreation } from './client';
import { CreationSelect } from './CreationSelect';

interface CreationBlogGraphDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  graph: BlogContentGraph;
  articles: BlogArticleBundle[];
  onSaved: (next: BlogContentGraph) => void;
}

const RELATION_TYPE_OPTIONS: Array<{ value: BlogRelationType; label: string }> = [
  { value: 'sequence', label: '顺序延续 (sequence)' },
  { value: 'related', label: '双向关联 (related)' },
  { value: 'applied-in', label: '落地应用 (applied-in)' },
  { value: 'reflection', label: '对照反思 (reflection)' },
];

export function CreationBlogGraphDialog({
  open,
  onOpenChange,
  graph,
  articles,
  onSaved,
}: CreationBlogGraphDialogProps) {
  const [mode, setMode] = useState<'trails' | 'relations'>('trails');
  const [trails, setTrails] = useState<BlogTrail[]>([]);
  const [relations, setRelations] = useState<BlogRelation[]>([]);
  const [saving, setSaving] = useState(false);

  const [newTrailId, setNewTrailId] = useState('');
  const [newTrailName, setNewTrailName] = useState('');
  const [newTrailLabel, setNewTrailLabel] = useState('');

  const [relFrom, setRelFrom] = useState('');
  const [relTo, setRelTo] = useState('');
  const [relType, setRelType] = useState<BlogRelationType>('related');
  const [relReason, setRelReason] = useState('');

  useEffect(() => {
    if (!open) return;
    setTrails(graph.trails.map((t) => ({ ...t, articles: [...t.articles] })));
    setRelations(graph.relations.map((r) => ({ ...r })));
  }, [open, graph]);

  const visibleArticles = articles.filter((a) => a.publish_enabled && !a.frontmatter.hidden);
  const articleTitleBySlug = new Map(articles.map((a) => [a.blog_slug, a.frontmatter.title || a.blog_slug]));

  const articleOptions = [
    { value: '', label: '选择文章…' },
    ...visibleArticles.map((a) => ({
      value: a.blog_slug,
      label: `${a.frontmatter.title || a.blog_slug} (${a.blog_slug})`,
    })),
  ];

  const handleAddTrail = () => {
    const id = newTrailId.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-');
    const name = newTrailName.trim();
    if (!id || !name) {
      toast.error('请填写脉络 ID（英文/连字符）和名称');
      return;
    }
    if (trails.some((t) => t.id === id)) {
      toast.error(`脉络 ID「${id}」已存在`);
      return;
    }
    setTrails((prev) => [
      ...prev,
      { id, name, label: newTrailLabel.trim() || name, description: '', articles: [] },
    ]);
    setNewTrailId('');
    setNewTrailName('');
    setNewTrailLabel('');
  };

  const handleToggleTrailArticle = (trailId: string, slug: string) => {
    setTrails((prev) =>
      prev.map((t) => {
        if (t.id !== trailId) return t;
        const exists = t.articles.includes(slug);
        return {
          ...t,
          articles: exists ? t.articles.filter((s) => s !== slug) : [...t.articles, slug],
        };
      }),
    );
  };

  const handleAddRelation = () => {
    if (!relFrom || !relTo || relFrom === relTo || !relReason.trim()) {
      toast.error('请选择两篇不同文章并填写推荐理由');
      return;
    }
    setRelations((prev) => [
      ...prev,
      { from: relFrom, to: relTo, type: relType, reason: relReason.trim() },
    ]);
    setRelReason('');
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await requestCreation({
        operation: 'update_blog_graph',
        graph: { trails, relations },
      });
      if (res.blog_graph) onSaved(res.blog_graph);
      toast.success('内容图谱已保存（发布博客后生效）');
      onOpenChange(false);
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '保存内容图谱失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-[10000]" style={WINDOW_DRAG_STYLE}>
          <Dialog.Content
            className="modal-panel fixed inset-0 z-[10000] m-auto flex h-[82vh] w-full max-w-[760px] flex-col p-5 focus:outline-none"
            style={WINDOW_NO_DRAG_STYLE}
          >
            <div className="mb-4 flex items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <Dialog.Title className="text-16 font-semibold text-[var(--text-primary)]">
                  内容图谱管理
                </Dialog.Title>
                <SegmentedControl
                  aria-label="图谱视图"
                  value={mode}
                  height={28}
                  optionHeight={24}
                  onValueChange={(v) => setMode(v as 'trails' | 'relations')}
                  options={[
                    { value: 'trails', label: `阅读脉络 (${trails.length})` },
                    { value: 'relations', label: `文章关系 (${relations.length})` },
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

            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
              {mode === 'trails' ? (
                <>
                  <div className="grid grid-cols-1 gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3 sm:grid-cols-4">
                    <Input size="sm" value={newTrailId} onChange={setNewTrailId} placeholder="ID（如 ai-agents）" />
                    <Input size="sm" value={newTrailName} onChange={setNewTrailName} placeholder="脉络名称" />
                    <Input size="sm" value={newTrailLabel} onChange={setNewTrailLabel} placeholder="副标题标签（可选）" />
                    <Button size="sm" compact onClick={handleAddTrail}>
                      <Plus size={13} aria-hidden="true" /> 新增脉络
                    </Button>
                  </div>

                  {trails.map((trail) => (
                    <div
                      key={trail.id}
                      className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <span className="text-13 font-semibold text-[var(--text-primary)]">{trail.name}</span>
                          <span className="ml-2 font-mono text-11 text-[var(--text-tertiary)]">{trail.id}</span>
                        </div>
                        <Button
                          size="xs"
                          variant="secondary"
                          tone="quiet"
                          compact
                          aria-label={`删除脉络 ${trail.name}`}
                          onClick={() => setTrails((prev) => prev.filter((t) => t.id !== trail.id))}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </Button>
                      </div>

                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {trail.articles.map((slug) => (
                          <span
                            key={slug}
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface)] px-2.5 py-0.5 text-11 text-[var(--text-primary)]"
                          >
                            <span className="max-w-[220px] truncate">{articleTitleBySlug.get(slug) || slug}</span>
                            <button
                              type="button"
                              onClick={() => handleToggleTrailArticle(trail.id, slug)}
                              className="text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                            >
                              <X size={11} aria-hidden="true" />
                            </button>
                          </span>
                        ))}
                        {trail.articles.length === 0 && (
                          <span className="text-11 text-[var(--text-tertiary)]">暂未添加文章</span>
                        )}
                      </div>

                      <div className="mt-2.5 max-w-[340px]">
                        <CreationSelect
                          size="sm"
                          className="w-full"
                          label="向脉络添加文章"
                          value=""
                          onValueChange={(slug) => {
                            if (slug && !trail.articles.includes(slug)) {
                              handleToggleTrailArticle(trail.id, slug);
                            }
                          }}
                          options={[
                            { value: '', label: '+ 添加文章到此脉络…' },
                            ...visibleArticles
                              .filter((a) => !trail.articles.includes(a.blog_slug))
                              .map((a) => ({
                                value: a.blog_slug,
                                label: a.frontmatter.title || a.blog_slug,
                              })),
                          ]}
                        />
                      </div>
                    </div>
                  ))}
                </>
              ) : (
                <>
                  <div className="flex flex-col gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <CreationSelect size="sm" className="w-full" label="源文章" value={relFrom} onValueChange={setRelFrom} options={articleOptions} />
                      <CreationSelect size="sm" className="w-full" label="关系类型" value={relType} onValueChange={(v) => setRelType(v as BlogRelationType)} options={RELATION_TYPE_OPTIONS} />
                      <CreationSelect size="sm" className="w-full" label="目标文章" value={relTo} onValueChange={setRelTo} options={articleOptions} />
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <Input size="sm" value={relReason} onChange={setRelReason} placeholder="一句话说明两篇文章的推荐关联理由" />
                      </div>
                      <Button size="sm" compact onClick={handleAddRelation}>
                        <Plus size={13} aria-hidden="true" /> 添加关系
                      </Button>
                    </div>
                  </div>

                  <ul className="divide-y divide-[var(--border-default)] overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)]">
                    {relations.map((rel, idx) => (
                      <li key={`${rel.from}-${rel.to}-${idx}`} className="flex items-start justify-between gap-3 px-3.5 py-2.5">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5 text-12 font-medium text-[var(--text-primary)]">
                            <span>{articleTitleBySlug.get(rel.from) || rel.from}</span>
                            <ArrowRight size={12} className="text-[var(--text-tertiary)]" aria-hidden="true" />
                            <span className="rounded bg-[var(--surface-chip)] px-1.5 py-0.5 font-mono text-10 text-[var(--text-secondary)]">
                              {rel.type}
                            </span>
                            <ArrowRight size={12} className="text-[var(--text-tertiary)]" aria-hidden="true" />
                            <span>{articleTitleBySlug.get(rel.to) || rel.to}</span>
                          </div>
                          <p className="mt-1 text-11 text-[var(--text-secondary)]">{rel.reason}</p>
                        </div>
                        <Button
                          size="xs"
                          variant="secondary"
                          tone="quiet"
                          compact
                          aria-label="删除关系"
                          onClick={() => setRelations((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </Button>
                      </li>
                    ))}
                    {relations.length === 0 && (
                      <li className="py-8 text-center text-12 text-[var(--text-tertiary)]">暂无显式文章关系</li>
                    )}
                  </ul>
                </>
              )}
            </div>

            <div className="mt-4 flex items-center justify-end gap-2">
              <Button size="sm" variant="secondary" compact disabled={saving} onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button size="sm" compact disabled={saving} onClick={() => { void handleSave(); }}>
                {saving ? '保存中…' : '保存图谱'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
