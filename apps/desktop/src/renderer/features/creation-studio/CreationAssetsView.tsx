import { useEffect, useState } from 'react';
import { Cloud, CloudUpload, ExternalLink, FilePlus2, FolderOpen, FolderPlus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  CREATION_ASSET_KINDS,
  type CreationAsset,
  type CreationAssetKind,
} from '@umeda/maker-shared/creation-studio';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';
import { cn } from '@/lib/utils';
import { CloudStorageCard } from '@/features/cloud-storage/CloudStorageCard';
import { requestCloudStorage, useCloudStorageStatus } from '@/features/cloud-storage/client';
import { requestCreation } from './client';
import { CreationSelect } from './CreationSelect';

interface CreationAssetsViewProps {
  version: number;
  createSignal?: number;
  onChanged: () => void;
}

export function CreationAssetsView({ version, createSignal = 0, onChanged }: CreationAssetsViewProps) {
  const { t } = useTranslation();
  const { status: cloudStatus } = useCloudStorageStatus();
  const cloudConnected = cloudStatus?.connected === true;
  const [kindFilter, setKindFilter] = useState<string>('all');
  const [assets, setAssets] = useState<CreationAsset[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploadingAssetId, setUploadingAssetId] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [assetKind, setAssetKind] = useState<CreationAssetKind>('template');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [url, setUrl] = useState('');
  const [localPath, setLocalPath] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void requestCreation({
      operation: 'list_assets',
      ...(kindFilter !== 'all' ? { kind: kindFilter } : {}),
    })
      .then((res) => {
        if (alive) {
          setAssets(res.assets ?? []);
          setLoading(false);
        }
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [kindFilter, version]);

  useEffect(() => {
    if (createSignal > 0) {
      setEditingId(null);
      setAssetKind(kindFilter !== 'all' ? kindFilter : 'template');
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

  const handleDelete = async (id: string) => {
    try {
      await requestCreation({ operation: 'delete_asset', id });
      onChanged();
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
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

  return (
    <div className="flex flex-col gap-5 px-7 pb-8 pt-5">
      <CloudStorageCard />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-15 font-semibold text-[var(--text-primary)]">{t('umedaCreation.assets.title')}</h2>
          <p className="text-12 text-[var(--text-secondary)]">{t('umedaCreation.assets.subtitle')}</p>
        </div>
      </div>

      {/* Category Filter */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(['all', ...CREATION_ASSET_KINDS] as const).map((k) => (
          <button
            key={k}
            type="button"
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

      {formOpen && (
        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <CreationSelect
              size="md"
              className="w-full"
              label={t('umedaCreation.assets.title')}
              value={assetKind}
              onValueChange={setAssetKind}
              options={CREATION_ASSET_KINDS.map((k) => ({
                value: k,
                label: t(`umedaCreation.assetKind.${k}`),
              }))}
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
              <Button size="xs" variant="secondary" onClick={() => { void handlePickPath('file'); }}>
                <FilePlus2 size={12} aria-hidden="true" />
                {t('umedaCreation.artifacts.bindFile')}
              </Button>
              <Button size="xs" variant="secondary" onClick={() => { void handlePickPath('directory'); }}>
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
            <Button size="xs" disabled={saving || !title.trim()} onClick={() => { void handleSave(); }}>
              {t('umedaCreation.save')}
            </Button>
            <Button size="xs" variant="secondary" onClick={() => setFormOpen(false)}>
              {t('umedaCreation.cancel')}
            </Button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-12"><Spinner /></div>
      ) : assets.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-default)] px-6 py-14 text-center">
          <p className="text-15 font-medium text-[var(--text-primary)]">{t('umedaCreation.assets.empty')}</p>
          <p className="mt-1.5 text-13 text-[var(--text-secondary)]">{t('umedaCreation.assets.emptyHint')}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {assets.map((asset) => (
            <article
              key={asset.id}
              className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-4"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="rounded bg-[var(--surface-chip)] px-1.5 py-0.5 text-11 font-medium text-[var(--text-secondary)]">
                      {t(`umedaCreation.assetKind.${asset.kind}`, { defaultValue: asset.kind })}
                    </span>
                    <h3 className="truncate text-14 font-semibold text-[var(--text-primary)]" title={asset.title}>
                      {asset.title}
                    </h3>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button size="xs" variant="secondary" onClick={() => openEditForm(asset)}>
                      {t('umedaCreation.edit')}
                    </Button>
                    <Button
                      size="xs"
                      variant="secondary"
                      tone="danger"
                      aria-label={t('umedaCreation.delete')}
                      onClick={() => { void handleDelete(asset.id); }}
                    >
                      <Trash2 size={11} aria-hidden="true" />
                    </Button>
                  </div>
                </div>

                {asset.description && (
                  <p className="mt-1.5 whitespace-pre-wrap text-12 text-[var(--text-secondary)]">{asset.description}</p>
                )}

                {asset.tags.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {asset.tags.map((tag) => (
                      <span key={tag} className="rounded-full bg-[var(--surface)] px-2 py-0.5 text-11 text-[var(--text-tertiary)]">
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {(asset.url || asset.local_path || asset.cloud_ref) && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] pt-2.5 text-11">
                  <div className="min-w-0 flex-1 truncate text-[var(--text-tertiary)]">
                    {asset.url && (
                      <a
                        href={asset.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[var(--accent-emphasis)] hover:underline"
                      >
                        <ExternalLink size={11} aria-hidden="true" />
                        <span className="truncate" title={asset.url}>{asset.url}</span>
                      </a>
                    )}
                    {asset.local_path && (
                      <div className="truncate" title={asset.local_path}>{asset.local_path}</div>
                    )}
                    {asset.cloud_ref && (
                      <div className="mt-0.5 flex items-center gap-1.5">
                        <span className="inline-flex items-center gap-0.5 text-[var(--accent-emphasis)]">
                          <Cloud size={10} aria-hidden="true" />
                          {asset.cloud_ref.remote_path}
                        </span>
                        {asset.cloud_ref.web_url && (
                          <a
                            href={asset.cloud_ref.web_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 text-[var(--accent-emphasis)] hover:underline"
                          >
                            <ExternalLink size={10} aria-hidden="true" />
                            {t('umedaCloudStorage.openInDrive')}
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                  {asset.local_path && (
                    asset.local_exists !== false ? (
                      <div className="flex shrink-0 items-center gap-1">
                        <Button size="xs" variant="secondary" onClick={() => { void handleOpenLocal(asset.id, true); }}>
                          <FolderOpen size={11} aria-hidden="true" />
                          {t('umedaCreation.artifacts.reveal')}
                        </Button>
                        <Button size="xs" variant="secondary" onClick={() => { void handleOpenLocal(asset.id, false); }}>
                          {t('umedaCreation.artifacts.open')}
                        </Button>
                        {cloudConnected && (
                          <Button
                            size="xs"
                            variant="secondary"
                            disabled={uploadingAssetId === asset.id}
                            onClick={() => { void handleUploadAssetToCloud(asset); }}
                          >
                            <CloudUpload size={11} aria-hidden="true" />
                            {asset.cloud_ref ? t('umedaCloudStorage.reupload') : t('umedaCloudStorage.upload')}
                          </Button>
                        )}
                      </div>
                    ) : (
                      <span className="rounded bg-[var(--surface-chip)] px-1.5 py-0.5 text-10 text-[var(--text-tertiary)]">
                        {asset.device_hint
                          ? t('umedaCreation.artifacts.otherDevice', { device: asset.device_hint })
                          : t('umedaCreation.artifacts.notOnThisDevice')}
                      </span>
                    )
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
