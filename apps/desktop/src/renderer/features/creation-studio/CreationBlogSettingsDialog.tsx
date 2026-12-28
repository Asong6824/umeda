import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { CloudDownload, Download, FolderOutput, History, RefreshCw, RotateCcw, ShieldCheck, X } from 'lucide-react';
import type {
  BlogPublisherPublicConfig,
  BlogReleaseSummary,
  BlogSiteSchema,
} from '@umeda/maker-shared/blog-studio';
import { WINDOW_DRAG_STYLE, WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';
import { requestCreation } from './client';

interface CreationBlogSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: BlogPublisherPublicConfig | null;
  schema: BlogSiteSchema;
  onConfigUpdated: (next: BlogPublisherPublicConfig) => void;
  onSchemaUpdated: (next: BlogSiteSchema) => void;
  onImported: () => void;
}

type SettingsTab = 'site' | 'tos' | 'releases';

export function CreationBlogSettingsDialog({
  open,
  onOpenChange,
  config,
  schema,
  onConfigUpdated,
  onSchemaUpdated,
  onImported,
}: CreationBlogSettingsDialogProps) {
  const [subTab, setSubTab] = useState<SettingsTab>('site');

  const [siteUrl, setSiteUrl] = useState('');
  const [localRepoPath, setLocalRepoPath] = useState('');
  const [defaultAuthor, setDefaultAuthor] = useState('阿松');
  const [revalidateSecret, setRevalidateSecret] = useState('');
  const [previewSecret, setPreviewSecret] = useState('');

  const [tosEndpoint, setTosEndpoint] = useState('tos-cn-beijing.volces.com');
  const [tosRegion, setTosRegion] = useState('cn-beijing');
  const [tosBucket, setTosBucket] = useState('blog-assets-asong');
  const [tosPublicBaseUrl, setTosPublicBaseUrl] = useState('https://blog-assets-asong.tos-cn-beijing.volces.com');
  const [tosAk, setTosAk] = useState('');
  const [tosSk, setTosSk] = useState('');

  const [saving, setSaving] = useState(false);
  const [syncingSchema, setSyncingSchema] = useState(false);
  const [importing, setImporting] = useState(false);
  const [restoringCloud, setRestoringCloud] = useState(false);
  const [overwriteCloudTarget, setOverwriteCloudTarget] = useState<{ rev?: string } | null>(null);
  const [exporting, setExporting] = useState(false);

  const [releases, setReleases] = useState<BlogReleaseSummary[]>([]);
  const [loadingReleases, setLoadingReleases] = useState(false);
  const [rollbackTarget, setRollbackTarget] = useState<BlogReleaseSummary | null>(null);
  const [rollingBack, setRollingBack] = useState(false);

  useEffect(() => {
    if (!open || !config) return;
    setSiteUrl(config.site_url);
    setLocalRepoPath(config.local_repo_path);
    setDefaultAuthor(config.default_author || '阿松');
    setRevalidateSecret('');
    setPreviewSecret('');
    setTosEndpoint(config.tos_endpoint || 'tos-cn-beijing.volces.com');
    setTosRegion(config.tos_region || 'cn-beijing');
    setTosBucket(config.tos_bucket || 'blog-assets-asong');
    setTosPublicBaseUrl(config.tos_public_base_url || 'https://blog-assets-asong.tos-cn-beijing.volces.com');
    setTosAk('');
    setTosSk('');
  }, [open, config]);

  useEffect(() => {
    if (!open || subTab !== 'releases') return;
    let alive = true;
    setLoadingReleases(true);
    void requestCreation({ operation: 'list_blog_releases' })
      .then((res) => {
        if (alive) setReleases(res.releases ?? []);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLoadingReleases(false);
      });
    return () => { alive = false; };
  }, [open, subTab]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await requestCreation({
        operation: 'update_blog_config',
        config: {
          site_url: siteUrl,
          local_repo_path: localRepoPath,
          default_author: defaultAuthor,
          ...(revalidateSecret.trim() ? { revalidate_secret: revalidateSecret.trim() } : {}),
          ...(previewSecret.trim() ? { preview_secret: previewSecret.trim() } : {}),
          tos_endpoint: tosEndpoint,
          tos_region: tosRegion,
          tos_bucket: tosBucket,
          tos_public_base_url: tosPublicBaseUrl,
          ...(tosAk.trim() ? { tos_access_key: tosAk.trim() } : {}),
          ...(tosSk.trim() ? { tos_secret_key: tosSk.trim() } : {}),
        },
      });
      if (res.blog_config) onConfigUpdated(res.blog_config);
      setRevalidateSecret('');
      setPreviewSecret('');
      setTosAk('');
      setTosSk('');
      toast.success('博客发布与 TOS 配置已安全保存');
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '保存配置失败');
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshSchema = async () => {
    setSyncingSchema(true);
    try {
      const res = await requestCreation({ operation: 'refresh_blog_schema' });
      if (res.blog_schema) {
        onSchemaUpdated(res.blog_schema);
        toast.success(`已同步站点 Schema（${res.blog_schema.mdx_components.length} 个已注册组件）`);
      }
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '同步站点 Schema 失败');
    } finally {
      setSyncingSchema(false);
    }
  };

  const handlePickRepo = async () => {
    try {
      const res = await requestCreation({ operation: 'pick_local_file', mode: 'directory' });
      if (res.picked?.path) setLocalRepoPath(res.picked.path);
    } catch {
      // ignore
    }
  };

  const handleImportRepo = async (overwrite: boolean) => {
    if (!localRepoPath.trim()) {
      toast.error('请先选择或填写本地 personalsite 仓库路径');
      return;
    }
    setImporting(true);
    try {
      const res = await requestCreation({
        operation: 'import_local_blog_repo',
        repo_path: localRepoPath.trim(),
        overwrite_existing: overwrite,
      });
      toast.success(
        `导入完成：新增/更新 ${res.imported_count ?? 0} 篇，跳过 ${res.skipped_count ?? 0} 篇，脉络 ${res.imported_trails ?? 0} 条`,
      );
      onImported();
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '导入本地仓库失败');
    } finally {
      setImporting(false);
    }
  };

  const handleRestoreCloudBlog = async (overwrite: boolean, rev?: string) => {
    setRestoringCloud(true);
    try {
      const res = await requestCreation({
        operation: 'import_cloud_blog_release',
        ...(rev ? { rev } : {}),
        overwrite_existing: overwrite,
      });
      setOverwriteCloudTarget(null);
      toast.success(
        `已从云端快照（${res.published_rev ?? ''}）恢复：文章 ${res.imported_count ?? 0} 篇，跳过 ${res.skipped_count ?? 0} 篇，脉络 ${res.imported_trails ?? 0} 条`,
      );
      onImported();
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '从云端快照恢复博客失败');
    } finally {
      setRestoringCloud(false);
    }
  };

  const handleExportArchive = async (includeUnpublished: boolean) => {
    setExporting(true);
    try {
      const picked = await requestCreation({ operation: 'pick_local_file', mode: 'directory' });
      const targetDir = picked.picked?.path;
      if (!targetDir) return;
      const res = await requestCreation({
        operation: 'export_blog_to_local_repo',
        target_dir: targetDir,
        include_unpublished: includeUnpublished,
      });
      toast.success(
        `已导出 ${res.exported_count ?? 0} 篇 MDX 与关系图谱到 ${res.exported_dir ?? targetDir}`,
      );
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '导出 MDX 归档失败');
    } finally {
      setExporting(false);
    }
  };

  const handleConfirmRollback = async () => {
    if (!rollbackTarget) return;
    setRollingBack(true);
    try {
      const res = await requestCreation({
        operation: 'rollback_blog_release',
        rev: rollbackTarget.rev,
      });
      setRollbackTarget(null);
      toast.success(
        res.revalidated
          ? `已回滚至 ${rollbackTarget.rev} 并刷新线上缓存`
          : `已回滚云端快照至 ${rollbackTarget.rev}${res.revalidate_error ? `（${res.revalidate_error}）` : ''}`,
      );
      const next = await requestCreation({ operation: 'list_blog_releases' });
      setReleases(next.releases ?? []);
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '回滚版本失败');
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
              className="modal-panel fixed inset-0 z-[10000] m-auto flex h-fit max-h-[86vh] w-full max-w-[620px] flex-col p-5 focus:outline-none"
              style={WINDOW_NO_DRAG_STYLE}
            >
              <div className="mb-4 flex items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <Dialog.Title className="text-16 font-semibold text-[var(--text-primary)]">
                    博客发布与存储配置
                  </Dialog.Title>
                  <SegmentedControl
                    aria-label="博客配置分类"
                    value={subTab}
                    height={28}
                    optionHeight={24}
                    onValueChange={(v) => setSubTab(v as SettingsTab)}
                    options={[
                      { value: 'site', label: '站点与导入' },
                      { value: 'tos', label: '火山引擎 TOS' },
                      { value: 'releases', label: '历史版本' },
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

              <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto pr-1">
                {subTab === 'site' && (
                  <>
                    <div>
                      <label className="mb-1 block text-11 font-medium text-[var(--text-secondary)]">
                        个人网站地址（用于秒级刷新 `/api/revalidate`、草稿预览与自动同步 Schema）
                      </label>
                      <Input
                        value={siteUrl}
                        onChange={setSiteUrl}
                        placeholder="https://your-site.vercel.app 或 http://localhost:3000"
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 flex items-center justify-between text-11 font-medium text-[var(--text-secondary)]">
                          <span>Revalidate Secret</span>
                          {config?.revalidate_secret_configured && (
                            <span className="inline-flex items-center gap-1 text-[var(--text-tertiary)]">
                              <ShieldCheck size={11} aria-hidden="true" /> 已加密保存
                            </span>
                          )}
                        </label>
                        <Input
                          type="password"
                          value={revalidateSecret}
                          onChange={setRevalidateSecret}
                          placeholder={config?.revalidate_secret_configured ? '留空保持不变' : '输入 BLOG_REVALIDATE_SECRET'}
                        />
                      </div>
                      <div>
                        <label className="mb-1 flex items-center justify-between text-11 font-medium text-[var(--text-secondary)]">
                          <span>Preview Secret</span>
                          {config?.preview_secret_configured && (
                            <span className="inline-flex items-center gap-1 text-[var(--text-tertiary)]">
                              <ShieldCheck size={11} aria-hidden="true" /> 已加密保存
                            </span>
                          )}
                        </label>
                        <Input
                          type="password"
                          value={previewSecret}
                          onChange={setPreviewSecret}
                          placeholder={config?.preview_secret_configured ? '留空保持不变' : '输入 BLOG_PREVIEW_SECRET'}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-11 font-medium text-[var(--text-secondary)]">默认作者</label>
                        <Input value={defaultAuthor} onChange={setDefaultAuthor} placeholder="阿松" />
                      </div>
                      <div>
                        <label className="mb-1 block text-11 font-medium text-[var(--text-secondary)]">
                          站点 Schema 状态
                        </label>
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-elevated)] px-3 py-1.5 text-12 text-[var(--text-secondary)]">
                          <span>{Object.keys(schema.channels).length} 频道 · {schema.mdx_components.length} 组件</span>
                          <Button size="xs" variant="secondary" compact disabled={syncingSchema} onClick={() => { void handleRefreshSchema(); }}>
                            <RefreshCw size={11} aria-hidden="true" />
                            同步
                          </Button>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3.5">
                      <div className="mb-1.5 text-12 font-semibold text-[var(--text-primary)]">
                        从云端已发布快照恢复工作台
                      </div>
                      <p className="mb-2.5 text-11 text-[var(--text-secondary)]">
                        从个人 Cloudflare 中转的当前公开快照拉取文章与内容图谱，导入后会自动同步至多端 Vault。
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button size="xs" compact disabled={restoringCloud} onClick={() => { void handleRestoreCloudBlog(false); }}>
                          <CloudDownload size={12} aria-hidden="true" />
                          {restoringCloud ? '恢复中…' : '拉取缺失文章与图谱'}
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
                      <div className="mb-2 text-12 font-semibold text-[var(--text-primary)]">
                        从本地 `personalsite` 仓库只读导入存量文章与图谱
                      </div>
                      <p className="mb-2.5 text-11 text-[var(--text-secondary)]">
                        仅读取 `content/blog/**/*.mdx` 与 `src/data/content-graph.ts`，绝不修改或删除原仓库文件。
                      </p>
                      <div className="flex items-center gap-2">
                        <div className="min-w-0 flex-1">
                          <Input
                            size="sm"
                            value={localRepoPath}
                            onChange={setLocalRepoPath}
                            placeholder="/path/to/personalsite"
                          />
                        </div>
                        <Button size="sm" variant="secondary" compact onClick={() => { void handlePickRepo(); }}>
                          选择目录
                        </Button>
                      </div>
                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        <Button size="xs" compact disabled={importing} onClick={() => { void handleImportRepo(false); }}>
                          <Download size={12} aria-hidden="true" />
                          {importing ? '导入中…' : '导入缺失文章'}
                        </Button>
                        <Button size="xs" variant="secondary" compact disabled={importing} onClick={() => { void handleImportRepo(true); }}>
                          重新同步全部（覆盖已有）
                        </Button>
                      </div>
                    </div>

                    <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3.5">
                      <div className="mb-1.5 text-12 font-semibold text-[var(--text-primary)]">
                        一键导出 MDX 与关系图谱归档备份
                      </div>
                      <p className="mb-2.5 text-11 text-[var(--text-secondary)]">
                        将文章按 `content/blog/&lt;channel&gt;/&lt;column&gt;/&lt;slug&gt;.mdx` 格式导出至任意选定目录（含 `content-graph.json` 与交互组件/白板快照），绝不删除目标目录已有文件。
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button size="xs" variant="secondary" compact disabled={exporting} onClick={() => { void handleExportArchive(false); }}>
                          <FolderOutput size={12} aria-hidden="true" />
                          {exporting ? '导出中…' : '导出已发布文章'}
                        </Button>
                        <Button size="xs" variant="secondary" compact disabled={exporting} onClick={() => { void handleExportArchive(true); }}>
                          导出全部（含草稿）
                        </Button>
                      </div>
                    </div>
                  </>
                )}

                {subTab === 'tos' && (
                  <>
                    <p className="text-12 text-[var(--text-secondary)]">
                      配置后在博客编辑器中直接粘贴截图或拖入图片即可自动上传至火山引擎 TOS 并回填 URL。密钥经系统密钥环加密保存在本机，不会同步或写入仓库。
                    </p>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-11 font-medium text-[var(--text-secondary)]">TOS Endpoint</label>
                        <Input value={tosEndpoint} onChange={setTosEndpoint} placeholder="tos-cn-beijing.volces.com" />
                      </div>
                      <div>
                        <label className="mb-1 block text-11 font-medium text-[var(--text-secondary)]">TOS Region</label>
                        <Input value={tosRegion} onChange={setTosRegion} placeholder="cn-beijing" />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-11 font-medium text-[var(--text-secondary)]">Bucket</label>
                        <Input value={tosBucket} onChange={setTosBucket} placeholder="blog-assets-asong" />
                      </div>
                      <div>
                        <label className="mb-1 block text-11 font-medium text-[var(--text-secondary)]">公开访问域名</label>
                        <Input value={tosPublicBaseUrl} onChange={setTosPublicBaseUrl} placeholder="https://blog-assets-asong.tos-cn-beijing.volces.com" />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 flex items-center justify-between text-11 font-medium text-[var(--text-secondary)]">
                          <span>Access Key (AK)</span>
                          {config?.tos_credentials_configured && (
                            <span className="inline-flex items-center gap-1 text-[var(--text-tertiary)]">
                              <ShieldCheck size={11} aria-hidden="true" /> 已加密保存
                            </span>
                          )}
                        </label>
                        <Input
                          type="password"
                          value={tosAk}
                          onChange={setTosAk}
                          placeholder={config?.tos_credentials_configured ? '留空保持不变' : '输入 TOS_AK'}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-11 font-medium text-[var(--text-secondary)]">Secret Key (SK)</label>
                        <Input
                          type="password"
                          value={tosSk}
                          onChange={setTosSk}
                          placeholder={config?.tos_credentials_configured ? '留空保持不变' : '输入 TOS_SK'}
                        />
                      </div>
                    </div>
                  </>
                )}

                {subTab === 'releases' && (
                  <div className="flex flex-col gap-2">
                    <p className="text-12 text-[var(--text-secondary)]">
                      每次发布都会在 Cloudflare R2 生成不可变原子快照，随时可一键回滚到任意历史版本。
                    </p>
                    {loadingReleases ? (
                      <div className="py-8 text-center text-12 text-[var(--text-tertiary)]">加载历史版本中…</div>
                    ) : releases.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-[var(--border-default)] py-10 text-center text-12 text-[var(--text-tertiary)]">
                        暂无云端发布记录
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
                                    当前线上
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 text-11 text-[var(--text-tertiary)]">
                                {new Date(rel.publishedAt).toLocaleString()} · {rel.postCount} 篇文章
                                {rel.note ? ` · ${rel.note}` : ''}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <Button
                                size="xs"
                                variant="secondary"
                                compact
                                disabled={restoringCloud}
                                onClick={() => { void handleRestoreCloudBlog(false, rel.rev); }}
                              >
                                <CloudDownload size={11} aria-hidden="true" />
                                拉回工作台
                              </Button>
                              {idx > 0 && (
                                <Button
                                  size="xs"
                                  variant="secondary"
                                  compact
                                  onClick={() => setRollbackTarget(rel)}
                                >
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
              </div>

              {subTab !== 'releases' && (
                <div className="mt-5 flex items-center justify-end gap-2">
                  <Button size="sm" variant="secondary" compact disabled={saving} onClick={() => onOpenChange(false)}>
                    关闭
                  </Button>
                  <Button size="sm" compact disabled={saving} onClick={() => { void handleSave(); }}>
                    {saving ? '保存中…' : '保存配置'}
                  </Button>
                </div>
              )}
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmDialog
        open={overwriteCloudTarget !== null}
        onOpenChange={(next) => { if (!next && !restoringCloud) setOverwriteCloudTarget(null); }}
        title="确认用云端快照覆盖本地博客"
        description="将以云端快照中的文章正文与图谱覆盖本地同名记录（不会删除仅存在于本地的草稿）。"
        confirmText="确认覆盖"
        cancelText="取消"
        loading={restoringCloud}
        onConfirm={() => { void handleRestoreCloudBlog(true, overwriteCloudTarget?.rev); }}
      />

      <ConfirmDialog
        open={rollbackTarget !== null}
        onOpenChange={(next) => { if (!next && !rollingBack) setRollbackTarget(null); }}
        title="确认回滚线上博客快照"
        description={`将线上博客立即切回版本 ${rollbackTarget?.rev ?? ''}（共 ${rollbackTarget?.postCount ?? 0} 篇文章）？操作可随时再次发布覆盖。`}
        confirmText="确认回滚"
        cancelText="取消"
        loading={rollingBack}
        onConfirm={() => { void handleConfirmRollback(); }}
      />
    </>
  );
}
