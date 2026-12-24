import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  Cloud,
  CloudUpload,
  ExternalLink,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  CREATION_EDITABLE_ASSET_KINDS,
  type CreationAsset,
  type CreationAssetKind,
} from '@umeda/maker-shared/creation-studio';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input, Textarea } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';
import { cn } from '@/lib/utils';
import { requestCloudStorage, useCloudStorageStatus } from '@/features/cloud-storage/client';
import { requestCreation } from './client';
import { CreationSelect } from './CreationSelect';

interface CreationAssetsViewProps {
  version: number;
  createSignal?: number;
  onChanged: () => void;
  onOpenCloudSettings?: () => void;
}

export function CreationAssetsView({
  version,
  createSignal = 0,
  onChanged,
  onOpenCloudSettings,
}: CreationAssetsViewProps) {
  const { t } = useTranslation();
  const { available: cloudAvailable, status: cloudStatus } = useCloudStorageStatus();
  const cloudConnected = cloudStatus?.connected === true;

  const [kindFilter, setKindFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);

  const [allAssets, setAllAssets] = useState<CreationAsset[]>([]);
  const [assets, setAssets] = useState<CreationAsset[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploadingAssetId, setUploadingAssetId] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [assetKind, setAssetKind] = useState<CreationAssetKind>('reference');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [url, setUrl] = useState('');
  const [localPath, setLocalPath] = useState('');
  const [saving, setSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<CreationAsset | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const hasFilter = kindFilter !== 'all' || deferredQuery.trim().length > 0;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void requestCreation({
      operation: 'list_assets',
      ...(kindFilter !== 'all' ? { kind: kindFilter } : {}),
      ...(deferredQuery.trim() ? { query: deferredQuery.trim() } : {}),
    })
      .then((res) => {
        if (!alive) return;
        const nextAssets = res.assets ?? [];
        setAssets(nextAssets);
        if (!hasFilter) setAllAssets(nextAssets);
        setLoading(false);
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [kindFilter, deferredQuery, hasFilter, version]);

  const hasLegacyTemplateAsset = useMemo(
    () => (allAssets.length > 0 ? allAssets : assets).some((item) => item.kind === 'template'),
    [allAssets, assets],
  );

  const filterKinds = useMemo(() => {
    const base: CreationAssetKind[] = [...CREATION_EDITABLE_ASSET_KINDS];
    if (hasLegacyTemplateAsset) base.push('template');
    return base;
  }, [hasLegacyTemplateAsset]);

  useEffect(() => {
    if (createSignal > 0) {
      setEditingId(null);
      const defaultKind = kindFilter !== 'all' && kindFilter !== 'template' ? kindFilter : 'reference';
      setAssetKind(defaultKind);
      setTitle('');
      setDescription('');
      setTags('');
      setUrl('');
      setLocalPath('');
      setFormOpen(true);
    }
  }, [createSignal, kindFilter]);

  const openEditForm = (asset: CreationAsset) => {
    setEditingId(asset.id);
    setAssetKind(asset.kind);
    setTitle(asset.title);
    setDescription(asset.description);
    setTags(asset.tags.join(', '));
    setUrl(asset.url ?? '');
    setLocalPath(asset.local_path ?? '');
    setFormOpen(true);
  };

  const handlePickPath = async (mode: 'file' | 'directory') => {
    try {
      const res = await requestCreation({ operation: 'pick_local_file', mode });
      if (!res.picked) return;
      setLocalPath(res.picked.path);
      if (!title.trim()) setTitle(res.picked.name);
    } catch {
      toast.error(t('umedaCreation.errors.openLocalFailed'));
    }
  };

  const handleSave = async () => {
    if (!title.trim()) return;
    setSaving(true);
    try {
      await requestCreation({
        operation: 'upsert_asset',
        asset: {
          ...(editingId ? { id: editingId } : {}),
          kind: assetKind,
          title: title.trim(),
          description,
          tags: tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
          url: url.trim() || null,
          local_path: localPath.trim() || null,
        },
      });
      setFormOpen(false);
      onChanged();
      toast.success(t('umedaCreation.assets.saved'));
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await requestCreation({ operation: 'delete_asset', id: deleteTarget.id });
      setDeleteTarget(null);
      onChanged();
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleOpenLocal = async (assetId: string, reveal: boolean) => {
    try {
      await requestCreation({ operation: 'open_artifact', asset_id: assetId, reveal });
    } catch {
      toast.error(t('umedaCreation.errors.openLocalFailed'));
    }
  };

  const handleUploadAssetToCloud = async (asset: CreationAsset) => {
    if (!asset.local_path) return;
    if (!cloudConnected) {
      onOpenCloudSettings?.();
      return;
    }
    setUploadingAssetId(asset.id);
    try {
      const fileName = (asset.local_path.split('/').pop() || asset.id).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]/g, '_');
      const remotePath = `creation/assets/${asset.kind}/${fileName}`;
      const uploadRes = await requestCloudStorage({
        operation: 'upload_file',
        local_path: asset.local_path,
        remote_path: remotePath,
        overwrite: true,
        skip_if_unchanged: true,
      });
      if (!uploadRes.upload?.ref) return;
      await requestCreation({
        operation: 'upsert_asset',
        asset: { id: asset.id, cloud_ref: uploadRes.upload.ref },
      });
      onChanged();
      toast.success(uploadRes.upload.skipped ? t('umedaCloudStorage.uploadSkipped') : t('umedaCloudStorage.uploadDone'));
    } catch (error) {
      toast.error(extractIpcError(error)?.message || t('umedaCloudStorage.errors.transferFailed'));
    } finally {
      setUploadingAssetId(null);
    }
  };

  const editableKindOptions = useMemo(() => {
    const list: CreationAssetKind[] = [...CREATION_EDITABLE_ASSET_KINDS];
    if (editingId && assetKind === 'template' && !list.includes('template')) {
      list.push('template');
    }
    return list.map((k) => ({
      value: k,
      label: t(`umedaCreation.assetKind.${k}`, { defaultValue: k }),
    }));
  }, [editingId, assetKind, t]);

  return (
    <div className="flex flex-col gap-4 px-7 pb-8 pt-4">
      {/* Unified Search + Category Filter Row (no CloudStorage ops card hijacking the viewport) */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-[220px] sm:w-[240px]">
            <Search
              size={13}
              className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-[var(--text-tertiary)]"
              aria-hidden="true"
            />
            <Input
              size="sm"
              inputClassName="pl-8"
              value={query}
              onChange={setQuery}
              placeholder={t('umedaCreation.assets.searchPlaceholder')}
            />
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {(['all', ...filterKinds] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kindFilter === k}
                onClick={() => setKindFilter(k)}
                className={cn(
                  'rounded-full px-3 py-1 text-12 transition-colors',
                  kindFilter === k
                    ? 'bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover-soft)]',
                )}
              >
                {k === 'all' ? t('umedaCreation.kind.all') : t(`umedaCreation.assetKind.${k}`, { defaultValue: k })}
              </button>
            ))}
          </div>

          {hasFilter && (
            <Button
              size="sm"
              variant="secondary"
              tone="quiet"
              compact
              onClick={() => {
                setKindFilter('all');
                setQuery('');
              }}
            >
              <RotateCcw size={12} aria-hidden="true" />
              {t('umedaCreation.resetFilters')}
            </Button>
          )}
        </div>

        <span className="text-12 text-[var(--text-tertiary)] tabular-nums">
          {t('umedaCreation.assets.count', { count: assets.length })}
        </span>
      </div>

      {formOpen && (
        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <CreationSelect
              size="md"
              className="w-full"
              label={t('umedaCreation.templates.kindLabel')}
              value={assetKind}
              onValueChange={setAssetKind}
              options={editableKindOptions}
            />
            <Input
              className="sm:col-span-2"
              value={title}
              onChange={setTitle}
              placeholder={t('umedaCreation.assets.titlePlaceholder')}
            />
            <Textarea
              className="sm:col-span-3"
              rows={2}
              value={description}
              onChange={setDescription}
              placeholder={t('umedaCreation.assets.descPlaceholder')}
            />
            <Input value={url} onChange={setUrl} placeholder={t('umedaCreation.assets.urlPlaceholder')} />
            <Input value={tags} onChange={setTags} placeholder={t('umedaCreation.form.tagsPlaceholder')} />
            <div className="flex items-center gap-1.5">
              <Button size="xs" variant="secondary" compact onClick={() => { void handlePickPath('file'); }}>
                <FilePlus2 size={12} aria-hidden="true" />
                {t('umedaCreation.artifacts.bindFile')}
              </Button>
              <Button size="xs" variant="secondary" compact onClick={() => { void handlePickPath('directory'); }}>
                <FolderPlus size={12} aria-hidden="true" />
                {t('umedaCreation.artifacts.bindDir')}
              </Button>
            </div>
            <Input
              className="sm:col-span-3"
              value={localPath}
              onChange={setLocalPath}
              placeholder={t('umedaCreation.assets.localPathPlaceholder')}
            />
          </div>
          <div className="mt-3 flex items-center gap-2">
            <Button size="xs" compact disabled={saving || !title.trim()} onClick={() => { void handleSave(); }}>
              {t('umedaCreation.save')}
            </Button>
            <Button size="xs" variant="secondary" compact onClick={() => setFormOpen(false)}>
              {t('umedaCreation.cancel')}
            </Button>
          </div>
        </div>
      )}

      {loading && assets.length === 0 ? (
        <div className="flex justify-center py-12"><Spinner /></div>
      ) : assets.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-default)] px-6 py-14 text-center">
          <p className="text-15 font-medium text-[var(--text-primary)]">{t('umedaCreation.assets.empty')}</p>
          <p className="mt-1.5 text-13 text-[var(--text-secondary)]">{t('umedaCreation.assets.emptyHint')}</p>
          {hasFilter && (
            <div className="mt-4 flex justify-center">
              <Button
                size="sm"
                variant="secondary"
                compact
                onClick={() => {
                  setKindFilter('all');
                  setQuery('');
                }}
              >
                {t('umedaCreation.resetFilters')}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {assets.map((asset) => {
            const hasLocal = Boolean(asset.local_path);
            const localExists = hasLocal && asset.local_exists !== false;
            const hasLink = Boolean(asset.url);
            const hasCloudLink = Boolean(asset.cloud_ref?.web_url);

            return (
              <article
                key={asset.id}
                className="flex min-w-0 flex-col justify-between gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-4"
              >
                <div className="min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="shrink-0 rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-11 font-medium text-[var(--text-secondary)]">
                        {t(`umedaCreation.assetKind.${asset.kind}`, { defaultValue: asset.kind })}
                      </span>
                      <h3 className="min-w-0 flex-1 truncate text-14 font-semibold text-[var(--text-primary)]" title={asset.title}>
                        {asset.title}
                      </h3>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {hasLink ? (
                        <Button
                          size="xs"
                          variant="secondary"
                          tone="quiet"
                          compact
                          aria-label={t('umedaCreation.artifacts.open')}
                          title={asset.url ?? undefined}
                          onClick={() => { void window.electronAPI?.openExternal?.(asset.url!); }}
                        >
                          <ExternalLink size={12} aria-hidden="true" />
                        </Button>
                      ) : localExists ? (
                        <Button
                          size="xs"
                          variant="secondary"
                          tone="quiet"
                          compact
                          onClick={() => { void handleOpenLocal(asset.id, false); }}
                        >
                          {t('umedaCreation.artifacts.open')}
                        </Button>
                      ) : null}

                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            size="xs"
                            variant="secondary"
                            tone="quiet"
                            compact
                            aria-label={t('umedaCreation.templates.moreActions')}
                            className="w-7 px-0"
                          >
                            <MoreHorizontal size={14} aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => openEditForm(asset)}>
                            <Pencil size={13} className="mr-2" aria-hidden="true" />
                            {t('umedaCreation.edit')}
                          </DropdownMenuItem>
                          {localExists && (
                            <>
                              <DropdownMenuItem onSelect={() => { void handleOpenLocal(asset.id, false); }}>
                                <ExternalLink size={13} className="mr-2" aria-hidden="true" />
                                {t('umedaCreation.artifacts.open')}
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => { void handleOpenLocal(asset.id, true); }}>
                                <FolderOpen size={13} className="mr-2" aria-hidden="true" />
                                {t('umedaCreation.artifacts.reveal')}
                              </DropdownMenuItem>
                            </>
                          )}
                          {localExists && cloudAvailable && (
                            <DropdownMenuItem
                              disabled={uploadingAssetId === asset.id}
                              onSelect={() => { void handleUploadAssetToCloud(asset); }}
                            >
                              <CloudUpload size={13} className="mr-2" aria-hidden="true" />
                              {cloudConnected
                                ? (asset.cloud_ref ? t('umedaCloudStorage.reupload') : t('umedaCloudStorage.upload'))
                                : t('umedaCreation.cloudStorageMenu')}
                            </DropdownMenuItem>
                          )}
                          {hasCloudLink && (
                            <DropdownMenuItem onSelect={() => { void window.electronAPI?.openExternal?.(asset.cloud_ref!.web_url!); }}>
                              <Cloud size={13} className="mr-2" aria-hidden="true" />
                              {t('umedaCloudStorage.openInDrive')}
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuSeparator />
                          <DropdownMenuItem variant="danger" onSelect={() => setDeleteTarget(asset)}>
                            <Trash2 size={13} className="mr-2" aria-hidden="true" />
                            {t('umedaCreation.delete')}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>

                  {asset.description && (
                    <p
                      className="mt-1.5 line-clamp-2 whitespace-pre-wrap text-12 text-[var(--text-secondary)] [overflow-wrap:anywhere]"
                      title={asset.description}
                    >
                      {asset.description}
                    </p>
                  )}

                  {asset.tags.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5 text-11 text-[var(--text-tertiary)]">
                      {asset.tags.slice(0, 6).map((tag) => (
                        <span key={tag}>#{tag}</span>
                      ))}
                    </div>
                  )}
                </div>

                {(asset.url || asset.local_path || asset.cloud_ref) && (
                  <div className="flex min-w-0 items-center justify-between gap-2 border-t border-[var(--border-default)] pt-2 text-11 text-[var(--text-tertiary)]">
                    <span
                      className="min-w-0 flex-1 truncate"
                      title={asset.url || asset.local_path || asset.cloud_ref?.remote_path}
                    >
                      {asset.url || asset.local_path || asset.cloud_ref?.remote_path}
                    </span>
                    {hasLocal && asset.local_exists === false && (
                      <span className="shrink-0 rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-10 text-[var(--text-tertiary)]">
                        {asset.device_hint
                          ? t('umedaCreation.artifacts.otherDevice', { device: asset.device_hint })
                          : t('umedaCreation.artifacts.notOnThisDevice')}
                      </span>
                    )}
                    {asset.cloud_ref && !(hasLocal && asset.local_exists === false) && (
                      <span className="inline-flex shrink-0 items-center gap-1 text-10 text-[var(--text-secondary)]">
                        <Cloud size={10} aria-hidden="true" />
                        Drive
                      </span>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open && !deleteBusy) setDeleteTarget(null); }}
        title={t('umedaCreation.assets.deleteConfirmTitle')}
        description={t('umedaCreation.assets.deleteConfirmDesc', { title: deleteTarget?.title ?? '' })}
        confirmText={t('umedaCreation.delete')}
        cancelText={t('umedaCreation.cancel')}
        confirmVariant="destructive"
        loading={deleteBusy}
        onConfirm={() => { void handleConfirmDelete(); }}
      />
    </div>
  );
}
