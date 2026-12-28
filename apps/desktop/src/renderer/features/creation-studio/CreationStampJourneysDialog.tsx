import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowDown, ArrowUp, Plus, Route, Trash2, X } from 'lucide-react';
import type { BlogArticleBundle } from '@umeda/maker-shared/blog-studio';
import type { StampJourney, StampStation } from '@umeda/maker-shared/stamp-studio';
import { WINDOW_DRAG_STYLE, WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { extractIpcError } from '@/utils/ipcError';
import { requestCreation } from './client';

interface CreationStampJourneysDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  journeys: StampJourney[];
  stations: StampStation[];
  articles: BlogArticleBundle[];
  onSaved: () => void;
}

export function CreationStampJourneysDialog({
  open,
  onOpenChange,
  journeys,
  stations,
  articles,
  onSaved,
}: CreationStampJourneysDialogProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [dateRange, setDateRange] = useState('');
  const [description, setDescription] = useState('');
  const [stationIds, setStationIds] = useState<string[]>([]);
  const [linkedSlugs, setLinkedSlugs] = useState<string[]>([]);
  const [stationFilter, setStationFilter] = useState('');
  const [saving, setSaving] = useState(false);

  const stationById = new Map(stations.map((s) => [s.id, s]));

  useEffect(() => {
    if (!open) return;
    if (selectedId) {
      const target = journeys.find((j) => j.id === selectedId);
      if (target) {
        setTitle(target.title);
        setDateRange(target.date_range);
        setDescription(target.description);
        setStationIds([...target.station_ids]);
        setLinkedSlugs([...target.linked_post_slugs]);
        return;
      }
    }
    if (journeys.length > 0 && selectedId === null) {
      const first = journeys[0];
      setSelectedId(first.id);
      setTitle(first.title);
      setDateRange(first.date_range);
      setDescription(first.description);
      setStationIds([...first.station_ids]);
      setLinkedSlugs([...first.linked_post_slugs]);
    }
  }, [open, selectedId, journeys]);

  const startNew = () => {
    setSelectedId('__new__');
    setTitle('');
    setDateRange('');
    setDescription('');
    setStationIds([]);
    setLinkedSlugs([]);
  };

  const handleSave = async () => {
    if (!title.trim()) {
      toast.error('请填写旅程标题');
      return;
    }
    setSaving(true);
    try {
      const res = await requestCreation({
        operation: 'upsert_stamp_journey',
        journey: {
          ...(selectedId && selectedId !== '__new__' ? { id: selectedId } : {}),
          title: title.trim(),
          date_range: dateRange.trim(),
          description,
          station_ids: stationIds,
          linked_post_slugs: linkedSlugs,
        },
      });
      if (res.stamp_journey) setSelectedId(res.stamp_journey.id);
      toast.success('旅程已保存');
      onSaved();
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '保存旅程失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setSaving(true);
    try {
      await requestCreation({ operation: 'delete_stamp_journey', id });
      setSelectedId(null);
      toast.success('已删除旅程');
      onSaved();
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '删除旅程失败');
    } finally {
      setSaving(false);
    }
  };

  const moveStation = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= stationIds.length) return;
    const next = [...stationIds];
    [next[idx], next[target]] = [next[target], next[idx]];
    setStationIds(next);
  };

  const filteredAddableStations = stations.filter((s) => {
    if (stationIds.includes(s.id)) return false;
    const q = stationFilter.trim().toLowerCase();
    if (!q) return true;
    return s.name.toLowerCase().includes(q) || s.id.includes(q) || s.prefecture.toLowerCase().includes(q);
  });

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-[10000]" style={WINDOW_DRAG_STYLE}>
          <Dialog.Content
            className="modal-panel fixed inset-0 z-[10000] m-auto flex h-[82vh] max-h-[720px] w-full max-w-[880px] flex-col p-5 focus:outline-none"
            style={WINDOW_NO_DRAG_STYLE}
          >
            <div className="mb-4 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Route size={16} className="text-[var(--text-secondary)]" aria-hidden="true" />
                <Dialog.Title className="text-16 font-semibold text-[var(--text-primary)]">
                  旅程线管理（串联车站记忆）
                </Dialog.Title>
              </div>
              <div className="flex items-center gap-2">
                <Button size="xs" variant="secondary" compact onClick={startNew}>
                  <Plus size={12} aria-hidden="true" />
                  新建旅程
                </Button>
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
            </div>

            <div className="grid min-h-0 flex-1 grid-cols-12 gap-4 overflow-hidden">
              {/* Left list */}
              <div className="col-span-4 flex min-h-0 flex-col gap-1.5 overflow-y-auto rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-2">
                {journeys.length === 0 && selectedId !== '__new__' ? (
                  <div className="p-4 text-center text-12 text-[var(--text-tertiary)]">
                    还没有旅程线，点击右上角「新建旅程」把一趟出行的车站串起来。
                  </div>
                ) : (
                  journeys.map((j) => (
                    <button
                      key={j.id}
                      type="button"
                      onClick={() => setSelectedId(j.id)}
                      className={cn(
                        'flex flex-col items-start rounded-lg px-3 py-2 text-left transition-colors',
                        selectedId === j.id
                          ? 'bg-[var(--surface-chip)] text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--surface)]',
                      )}
                    >
                      <span className="text-13 font-medium text-[var(--text-primary)]">{j.title}</span>
                      <span className="mt-0.5 text-11 text-[var(--text-tertiary)]">
                        {j.date_range || '未填时间'} · {j.station_ids.length} 站
                      </span>
                    </button>
                  ))
                )}
              </div>

              {/* Right editor */}
              <div className="col-span-8 flex min-h-0 flex-col gap-3 overflow-y-auto pr-1">
                {selectedId ? (
                  <>
                    <div className="grid grid-cols-12 gap-2.5">
                      <div className="col-span-7">
                        <label className="mb-1 block text-11 text-[var(--text-tertiary)]">旅程标题</label>
                        <Input
                          size="sm"
                          value={title}
                          onChange={setTitle}
                          placeholder="如：2025 东海道普通列车东行 / 关西通学日常"
                        />
                      </div>
                      <div className="col-span-5">
                        <label className="mb-1 block text-11 text-[var(--text-tertiary)]">时间段</label>
                        <Input
                          size="sm"
                          value={dateRange}
                          onChange={setDateRange}
                          placeholder="如：2025/05/25 或 2024–2025"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-11 text-[var(--text-tertiary)]">旅程简介 / 回忆</label>
                      <Textarea
                        rows={2}
                        value={description}
                        onChange={setDescription}
                        placeholder="记录这趟出行或这段时期串联这些车站的背景故事…"
                      />
                    </div>

                    {/* Ordered Stations */}
                    <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3">
                      <div className="mb-2 text-12 font-medium text-[var(--text-primary)]">
                        沿途经过的车站顺序（{stationIds.length} 站）
                      </div>
                      {stationIds.length > 0 && (
                        <div className="mb-3 flex flex-col gap-1">
                          {stationIds.map((sid, idx) => {
                            const st = stationById.get(sid);
                            return (
                              <div
                                key={`${sid}-${idx}`}
                                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface)] px-2.5 py-1.5 text-12"
                              >
                                <span className="truncate text-[var(--text-primary)]">
                                  <span className="mr-2 font-mono text-11 text-[var(--text-tertiary)]">
                                    {String(idx + 1).padStart(2, '0')}
                                  </span>
                                  {st ? `${st.name}（${st.prefecture}）` : sid}
                                </span>
                                <div className="flex items-center gap-1">
                                  <Button size="xs" variant="secondary" tone="quiet" compact onClick={() => moveStation(idx, -1)}>
                                    <ArrowUp size={11} aria-hidden="true" />
                                  </Button>
                                  <Button size="xs" variant="secondary" tone="quiet" compact onClick={() => moveStation(idx, 1)}>
                                    <ArrowDown size={11} aria-hidden="true" />
                                  </Button>
                                  <Button
                                    size="xs"
                                    variant="secondary"
                                    tone="quiet"
                                    compact
                                    onClick={() => setStationIds((prev) => prev.filter((_, i) => i !== idx))}
                                  >
                                    <X size={11} aria-hidden="true" />
                                  </Button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      <Input
                        size="sm"
                        value={stationFilter}
                        onChange={setStationFilter}
                        placeholder="搜索并点击添加车站到本旅程…"
                      />
                      <div className="mt-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                        {filteredAddableStations.slice(0, 24).map((st) => (
                          <button
                            key={st.id}
                            type="button"
                            onClick={() => setStationIds((prev) => [...prev, st.id])}
                            className="rounded-full border border-[var(--border-default)] bg-[var(--surface)] px-2.5 py-0.5 text-11 text-[var(--text-secondary)] hover:border-[var(--text-primary)] hover:text-[var(--text-primary)]"
                          >
                            + {st.name}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Linked Blog Posts */}
                    {articles.length > 0 && (
                      <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3">
                        <div className="mb-2 text-12 font-medium text-[var(--text-primary)]">关联博客游记</div>
                        <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                          {articles.map((art) => {
                            const active = linkedSlugs.includes(art.blog_slug);
                            return (
                              <button
                                key={art.work_id}
                                type="button"
                                onClick={() =>
                                  setLinkedSlugs((prev) =>
                                    active
                                      ? prev.filter((s) => s !== art.blog_slug)
                                      : [...prev, art.blog_slug],
                                  )
                                }
                                className={cn(
                                  'rounded-full border px-2.5 py-0.5 text-11 transition-colors',
                                  active
                                    ? 'border-[var(--text-primary)] bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                                    : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                                )}
                              >
                                {art.frontmatter.title}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="mt-auto flex items-center justify-between pt-2">
                      {selectedId !== '__new__' ? (
                        <Button
                          size="xs"
                          variant="secondary"
                          tone="quiet"
                          compact
                          disabled={saving}
                          onClick={() => { void handleDelete(selectedId); }}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                          删除旅程
                        </Button>
                      ) : <span />}
                      <Button size="sm" compact disabled={saving} onClick={() => { void handleSave(); }}>
                        {saving ? '保存中…' : '保存旅程'}
                      </Button>
                    </div>
                  </>
                ) : (
                  <div className="flex flex-1 items-center justify-center text-12 text-[var(--text-tertiary)]">
                    选择左侧旅程或点击「新建旅程」开始整理。
                  </div>
                )}
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
