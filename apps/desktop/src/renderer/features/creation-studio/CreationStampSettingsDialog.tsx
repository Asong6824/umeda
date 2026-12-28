import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { CloudDownload, Download, FolderOutput, History, RotateCcw, X } from 'lucide-react';
import type { StampReleaseSummary } from '@umeda/maker-shared/stamp-studio';
import { WINDOW_DRAG_STYLE, WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';
import { requestCreation } from './client';

interface CreationStampSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: () => void;
}

export function CreationStampSettingsDialog({
  open,
  onOpenChange,
  onImported,
}: CreationStampSettingsDialogProps) {
  const [tab, setTab] = useState<'sync' | 'releases'>('sync');
  const [repoPath, setRepoPath] = useState('');
  const [importing, setImporting] = useState(false);
  const [restoringCloud, setRestoringCloud] = useState(false);
  const [overwriteCloudTarget, setOverwriteCloudTarget] = useState<{ rev?: string } | null>(null);
  const [exporting, setExporting] = useState(false);

  const [releases, setReleases] = useState<StampReleaseSummary[]>([]);
  const [loadingReleases, setLoadingReleases] = useState(false);
  const [rollbackTarget, setRollbackTarget] = useState<StampReleaseSummary | null>(null);
  const [rollingBack, setRollingBack] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void requestCreation({ operation: 'get_blog_config' })
      .then((res) => {
        if (alive && res.blog_config?.local_repo_path) {
          setRepoPath(res.blog_config.local_repo_path);
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [open]);

  useEffect(() => {
    if (!open || tab !== 'releases') return;
    let alive = true;
    setLoadingReleases(true);
    void requestCreation({ operation: 'list_stamps_releases' })
      .then((res) => {
        if (alive) setReleases(res.stamps_releases ?? []);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLoadingReleases(false);
      });
    return () => { alive = false; };
  }, [open, tab]);

  const handlePickRepo = async () => {
    try {
      const res = await requestCreation({ operation: 'pick_local_file', mode: 'directory' });
      if (res.picked?.path) setRepoPath(res.picked.path);
    } catch {
      // ignore
    }
  };

  const handleImport = async (overwrite: boolean) => {
    if (!repoPath.trim()) {
      toast.error('请先选择或填写本地 personalsite 仓库路径');
      return;
    }
    setImporting(true);
    try {
      const res = await requestCreation({
        operation: 'import_local_stamps_repo',
        repo_path: repoPath.trim(),
        overwrite_existing: overwrite,
      });
      toast.success(
        `导入完成：车站 ${res.imported_stations ?? 0} 座，印章 ${res.imported_stamps ?? 0} 枚，路线 ${res.imported_routes ?? 0} 条`,
      );
      onImported();
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '导入印章数据失败');
    } finally {
      setImporting(false);
    }
  };

  const handleRestoreCloud = async (overwrite: boolean, rev?: string) => {
    setRestoringCloud(true);
    try {
      const res = await requestCreation({
        operation: 'import_cloud_stamps_release',
        ...(rev ? { rev } : {}),
        overwrite_existing: overwrite,
      });
      setOverwriteCloudTarget(null);
      toast.success(
        `已从云端快照（${res.published_rev ?? ''}）恢复：车站 ${res.imported_stations ?? 0} 座，印章 ${res.imported_stamps ?? 0} 枚，路线 ${res.imported_routes ?? 0} 条`,
      );
      onImported();
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '从云端快照恢复印章失败');
    } finally {
      setRestoringCloud(false);
    }
  };

  const handleExport = async (includeUnpublished: boolean) => {
    setExporting(true);
    try {
      const picked = await requestCreation({ operation: 'pick_local_file', mode: 'directory' });
      const targetDir = picked.picked?.path;
      if (!targetDir) return;
      const res = await requestCreation({
        operation: 'export_stamps_archive',
        target_dir: targetDir,
        include_unpublished: includeUnpublished,
      });
      toast.success(`已导出 ${res.exported_count ?? 0} 枚印章归档到 ${res.exported_stamps_path ?? targetDir}`);
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '导出印章归档失败');
    } finally {
      setExporting(false);
    }
  };

  const handleConfirmRollback = async () => {
    if (!rollbackTarget) return;
    setRollingBack(true);
    try {
      await requestCreation({
        operation: 'rollback_stamps_release',
        rev: rollbackTarget.rev,
      });
      setRollbackTarget(null);
      toast.success(`已回滚云端印章快照至 ${rollbackTarget.rev}`);
      const next = await requestCreation({ operation: 'list_stamps_releases' });
      setReleases(next.stamps_releases ?? []);
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '回滚印章快照失败');
    } finally {
      setRollingBack(false);
    }
  };

  return (
    <>
      <Dialog.Root open={open} onOpenChange={onOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="modal-scrim fixed inset-0 z-[10000]" style={WINDOW_DRAG_STYLE}>
            <Dialog.Content
              className="modal-panel fixed inset-0 z-[10000] m-auto flex h-fit max-h-[84vh] w-full max-w-[600px] flex-col p-5 focus:outline-none"
              style={WINDOW_NO_DRAG_STYLE}
            >
              <div className="mb-4 flex items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <Dialog.Title className="text-16 font-semibold text-[var(--text-primary)]">
                    印章导入、备份与云端快照
                  </Dialog.Title>
                  <SegmentedControl
                    aria-label="印章设置分类"
                    value={tab}
                    height={28}
                    optionHeight={24}
                    onValueChange={(v) => setTab(v as 'sync' | 'releases')}
                    options={[
                      { value: 'sync', label: '导入与备份' },
                      { value: 'releases', label: '云端快照' },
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

              {tab === 'sync' ? (
                <div className="flex flex-col gap-3.5">
                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3.5">
                    <div className="mb-1.5 text-12 font-semibold text-[var(--text-primary)]">
                      从云端已发布快照恢复工作台
                    </div>
                    <p className="mb-2.5 text-11 text-[var(--text-secondary)]">
                      从个人 Cloudflare 中转的当前公开快照拉取车站、印章、路线与旅程线，导入后会自动同步至多端 Vault。
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="xs" compact disabled={restoringCloud} onClick={() => { void handleRestoreCloud(false); }}>
                        <CloudDownload size={12} aria-hidden="true" />
                        {restoringCloud ? '恢复中…' : '拉取缺失车站与印章'}
                      </Button>
                      <Button
                        size="xs"
                        variant="secondary"
                        compact
                        disabled={restoringCloud}
                        onClick={() => setOverwriteCloudTarget({})}
                      >
                        用云端快照覆盖本地
                      </Button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3.5">
                    <div className="mb-1.5 text-12 font-semibold text-[var(--text-primary)]">
                      从本地 `personalsite` 仓库只读导入存量车站与印章
                    </div>
                    <p className="mb-2.5 text-11 text-[var(--text-secondary)]">
                      仅读取 `src/data/stamps.ts`，自动识别占位日期并保留已有的火山引擎 TOS 链接与路线图，绝不修改原仓库文件。
                    </p>
                    <div className="flex items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <Input
                          size="sm"
                          value={repoPath}
                          onChange={setRepoPath}
                          placeholder="/path/to/personalsite"
                        />
                      </div>
                      <Button size="sm" variant="secondary" compact onClick={() => { void handlePickRepo(); }}>
                        选择目录
                      </Button>
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <Button size="xs" compact disabled={importing} onClick={() => { void handleImport(false); }}>
                        <Download size={12} aria-hidden="true" />
                        {importing ? '导入中…' : '导入缺失车站与印章'}
                      </Button>
                      <Button size="xs" variant="secondary" compact disabled={importing} onClick={() => { void handleImport(true); }}>
                        重新同步全部（覆盖已有）
                      </Button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3.5">
                    <div className="mb-1.5 text-12 font-semibold text-[var(--text-primary)]">
                      导出完整印章与关系归档（JSON）
                    </div>
                    <p className="mb-2.5 text-11 text-[var(--text-secondary)]">
                      导出所有车站元数据、个人关系标签、故事与多段造访记忆、站间路线及旅程线，随时可离仓备份。
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="xs" variant="secondary" compact disabled={exporting} onClick={() => { void handleExport(false); }}>
                        <FolderOutput size={12} aria-hidden="true" />
                        {exporting ? '导出中…' : '导出已发布印章'}
                      </Button>
                      <Button size="xs" variant="secondary" compact disabled={exporting} onClick={() => { void handleExport(true); }}>
                        导出全部（含草稿）
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <p className="text-12 text-[var(--text-secondary)]">
                    每次发布都会在 Cloudflare R2 生成不可变 `public-stamps/` 原子快照，后续网站接入即可秒级读取并随时回滚。
                  </p>
                  {loadingReleases ? (
                    <div className="py-8 text-center text-12 text-[var(--text-tertiary)]">加载历史版本中…</div>
                  ) : releases.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--border-default)] py-10 text-center text-12 text-[var(--text-tertiary)]">
                      暂无云端印章快照记录
                    </div>
                  ) : (
                    <ul className="divide-y divide-[var(--border-default)] overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)]">
                      {releases.map((rel, idx) => (
                        <li key={rel.rev} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 text-13 font-medium text-[var(--text-primary)]">
                              <History size={13} className="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
                              <span className="truncate font-mono text-12">{rel.rev}</span>
                              {idx === 0 && (
                                <span className="rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-10 font-medium text-[var(--text-primary)]">
                                  当前云端
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-11 text-[var(--text-tertiary)]">
                              {new Date(rel.publishedAt).toLocaleString()} · {rel.stationCount} 站 · {rel.stampCount} 印章 · {rel.routeCount} 路线
                              {rel.note ? ` · ${rel.note}` : ''}
                            </div>
                          </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <Button
                                size="xs"
                                variant="secondary"
                                compact
                                disabled={restoringCloud}
                                onClick={() => { void handleRestoreCloud(false, rel.rev); }}
                              >
                                <CloudDownload size={11} aria-hidden="true" />
                                拉回工作台
                              </Button>
                              {idx > 0 && (
                                <Button size="xs" variant="secondary" compact onClick={() => setRollbackTarget(rel)}>
                                  <RotateCcw size={11} aria-hidden="true" />
                                  回滚到此版
                                </Button>
                              )}
                            </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmDialog
        open={overwriteCloudTarget !== null}
        onOpenChange={(next) => { if (!next && !restoringCloud) setOverwriteCloudTarget(null); }}
        title="确认用云端快照覆盖本地印章"
        description="将以云端快照中的车站、印章与路线覆盖本地同名记录（不会删除仅存在于本地的草稿）。"
        confirmText="确认覆盖"
        cancelText="取消"
        loading={restoringCloud}
        onConfirm={() => { void handleRestoreCloud(true, overwriteCloudTarget?.rev); }}
      />

      <ConfirmDialog
        open={rollbackTarget !== null}
        onOpenChange={(next) => { if (!next && !rollingBack) setRollbackTarget(null); }}
        title="确认回滚云端印章快照"
        description={`将云端印章快照立即切回 ${rollbackTarget?.rev ?? ''}（${rollbackTarget?.stampCount ?? 0} 枚印章）？`}
        confirmText="确认回滚"
        cancelText="取消"
        loading={rollingBack}
        onConfirm={() => { void handleConfirmRollback(); }}
      />
    </>
  );
}
