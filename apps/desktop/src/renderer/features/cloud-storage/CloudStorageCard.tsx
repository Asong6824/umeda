import { useEffect, useState } from 'react';
import { Cloud, FileJson, Link2, RefreshCw, Unlink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatStorageBytes } from '@umeda/maker-shared/cloud-storage';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';
import { requestCloudStorage, useCloudStorageStatus } from './client';

export function CloudStorageCard() {
  const { t } = useTranslation();
  const { available, status, loading, refresh } = useCloudStorageStatus();
  const [rootFolderDraft, setRootFolderDraft] = useState('umeda');
  const [busy, setBusy] = useState<'import' | 'auth' | 'save' | 'disconnect' | null>(null);

  useEffect(() => {
    if (status?.root_folder_name) {
      setRootFolderDraft(status.root_folder_name);
    }
  }, [status?.root_folder_name]);

  if (!available) return null;

  const handleImportJson = async () => {
    setBusy('import');
    try {
      const res = await requestCloudStorage({ operation: 'import_client_json' });
      if (!res.canceled) {
        toast.success(t('umedaCloudStorage.clientImported'));
        await refresh();
      }
    } catch (error) {
      toast.error(extractIpcError(error)?.message || t('umedaCloudStorage.errors.importFailed'));
    } finally {
      setBusy(null);
    }
  };

  const handleAuthorize = async () => {
    setBusy('auth');
    try {
      await requestCloudStorage({ operation: 'authorize' });
      toast.success(t('umedaCloudStorage.connectedToast'));
      await refresh();
    } catch (error) {
      toast.error(extractIpcError(error)?.message || t('umedaCloudStorage.errors.authFailed'));
    } finally {
      setBusy(null);
    }
  };

  const handleCancelAuthorize = async () => {
    try {
      await requestCloudStorage({ operation: 'cancel_authorize' });
    } catch {
      // ignore
    }
  };

  const handleSaveRoot = async () => {
    if (!rootFolderDraft.trim()) return;
    setBusy('save');
    try {
      await requestCloudStorage({ operation: 'update_config', root_folder_name: rootFolderDraft.trim() });
      toast.success(t('umedaCloudStorage.rootSaved'));
      await refresh();
    } catch (error) {
      toast.error(extractIpcError(error)?.message || t('umedaCloudStorage.errors.saveFailed'));
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnect = async () => {
    setBusy('disconnect');
    try {
      await requestCloudStorage({ operation: 'disconnect', clear_client: false });
      toast.success(t('umedaCloudStorage.disconnectedToast'));
      await refresh();
    } catch (error) {
      toast.error(extractIpcError(error)?.message || t('umedaCloudStorage.errors.saveFailed'));
    } finally {
      setBusy(null);
    }
  };

  const isAuthorizing = busy === 'auth' || status?.authorizing === true;
  const rootDirty = Boolean(status && rootFolderDraft.trim() && rootFolderDraft.trim() !== status.root_folder_name);

  return (
    <section className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Cloud size={15} className="text-[var(--text-primary)]" aria-hidden="true" />
            <h3 className="text-14 font-semibold text-[var(--text-primary)]">{t('umedaCloudStorage.title')}</h3>
            {loading ? (
              <Spinner size="sm" />
            ) : status?.connected ? (
              <span className="rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-11 font-medium text-[var(--accent-emphasis)]">
                {t('umedaCloudStorage.status.connected')}
              </span>
            ) : status?.configured_client ? (
              <span className="rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-11 text-[var(--text-secondary)]">
                {t('umedaCloudStorage.status.configured')}
              </span>
            ) : (
              <span className="rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-11 text-[var(--text-tertiary)]">
                {t('umedaCloudStorage.status.notConfigured')}
              </span>
            )}
          </div>
          <p className="mt-1 text-12 text-[var(--text-secondary)]">{t('umedaCloudStorage.subtitle')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="xs" variant="secondary" disabled={busy !== null} onClick={() => { void handleImportJson(); }}>
            <FileJson size={12} aria-hidden="true" />
            {status?.configured_client ? t('umedaCloudStorage.replaceClientJson') : t('umedaCloudStorage.importClientJson')}
          </Button>

          {status?.configured_client && !status.connected && (
            isAuthorizing ? (
              <Button size="xs" variant="secondary" onClick={() => { void handleCancelAuthorize(); }}>
                {t('umedaCloudStorage.cancelAuth')}
              </Button>
            ) : (
              <Button size="xs" disabled={busy !== null} onClick={() => { void handleAuthorize(); }}>
                <Link2 size={12} aria-hidden="true" />
                {t('umedaCloudStorage.connect')}
              </Button>
            )
          )}

          {status?.connected && (
            <>
              <Button size="xs" variant="secondary" disabled={busy !== null} onClick={() => { void refresh(); }}>
                <RefreshCw size={12} aria-hidden="true" />
              </Button>
              <Button size="xs" variant="secondary" disabled={busy !== null} onClick={() => { void handleDisconnect(); }}>
                <Unlink size={12} aria-hidden="true" />
                {t('umedaCloudStorage.disconnect')}
              </Button>
            </>
          )}
        </div>
      </div>

      {status && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-default)] pt-3 text-12">
          <div className="flex flex-wrap items-center gap-3 text-[var(--text-secondary)]">
            {status.account_email && (
              <span>{t('umedaCloudStorage.account')}: <strong className="font-medium text-[var(--text-primary)]">{status.account_email}</strong></span>
            )}
            {status.client_id_hint && (
              <span className="text-11 text-[var(--text-tertiary)]">Client: {status.client_id_hint}</span>
            )}
            {status.quota && (status.quota.usage_bytes !== null || status.quota.limit_bytes !== null) && (
              <span className="text-11 text-[var(--text-tertiary)]">
                {t('umedaCloudStorage.quota')}: {formatStorageBytes(status.quota.usage_bytes)}
                {status.quota.limit_bytes !== null ? ` / ${formatStorageBytes(status.quota.limit_bytes)}` : ''}
              </span>
            )}
            {!status.encryption_available && (
              <span className="text-11 text-[var(--error-fg)]">{t('umedaCloudStorage.encryptionUnavailable')}</span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <label className="text-11 text-[var(--text-tertiary)]">{t('umedaCloudStorage.rootFolder')}</label>
            <Input
              className="w-40"
              value={rootFolderDraft}
              onChange={setRootFolderDraft}
              placeholder="umeda"
            />
            {rootDirty && (
              <Button size="xs" disabled={busy === 'save'} onClick={() => { void handleSaveRoot(); }}>
                {t('umedaCreation.save')}
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
