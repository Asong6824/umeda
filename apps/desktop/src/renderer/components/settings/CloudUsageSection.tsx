/**
 * CloudUsageSection — 关于页「存储空间」里的云端占用分区。
 * ---------------------------------------------------------------------------
 * 只读：向 KOS 资料服务要每个资料库的云端占用（`cloudUsage` 命令，走既有
 * `kos:library` 窄通道，不新增 IPC）。数字口径与数据看板的同名卡片一致：
 *   · 云端实际占用 = 对象存储里真实存在的对象（含历史版本与已删文档的内容）；
 *   · 有效内容 = 当前清单仍引用的对象。
 * 中转没有 `vault-usage-v1` 时返回 404，这里显示「不支持」而不是报错。
 *
 * 不轮询：进入分区读一次，之后只在用户点刷新时再读（规则：打开界面不等于后台轮询）。
 * 不做清理入口：历史版本是否可删是另一条尚未裁决的破坏性决定。
 * 没有本机资料库宿主（未接自建中转）时整节不渲染。
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import { parseVaultUsage, type VaultUsage } from '@cindy/device-link';

import { formatBytes } from '@cindy/kos-workbench/ui/formatBytes';
import { Button } from '@/components/ui/button';
import { SettingsCard, SettingsRow, SettingsSection } from '@/components/ui/settings-rows';

interface CloudUsageEntry { id: string; name: string; usage: VaultUsage | null }

/** The host answer crosses IPC as `unknown`; keep the shape check next to the reader. */
function parseEntries(value: unknown): CloudUsageEntry[] {
  if (!Array.isArray(value)) throw new Error('INVALID_CLOUD_USAGE');
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('INVALID_CLOUD_USAGE');
    const { id, name, usage } = item as { id?: unknown; name?: unknown; usage?: unknown };
    if (typeof id !== 'string' || typeof name !== 'string') throw new Error('INVALID_CLOUD_USAGE');
    return { id, name, usage: usage === null ? null : parseVaultUsage(usage) };
  });
}

export function CloudUsageSection() {
  const { t, i18n } = useTranslation();
  const [available, setAvailable] = useState<boolean | null>(null);
  const [entries, setEntries] = useState<CloudUsageEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // in-flight 防重入（不进 state：操作期间界面不出现第二种文案）。
  const busyRef = useRef(false);
  const liveRef = useRef(true);

  const load = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setRefreshing(true);
    try {
      const reply = await window.electronAPI.kosLibrary.call({ command: 'cloudUsage', args: {} });
      if (!reply.ok) throw new Error(reply.error);
      const parsed = parseEntries(reply.result);
      if (liveRef.current) { setEntries(parsed); setFailed(false); }
    } catch {
      if (liveRef.current) setFailed(true);
    } finally {
      busyRef.current = false;
      if (liveRef.current) setRefreshing(false);
    }
  };

  useEffect(() => {
    liveRef.current = true;
    const api = window.electronAPI?.kosLibrary;
    if (!api) { setAvailable(false); return () => { liveRef.current = false; }; }
    void api.available().then(value => {
      if (!liveRef.current) return;
      setAvailable(value);
      if (value) void load();
    }).catch(() => { if (liveRef.current) setAvailable(false); });
    return () => { liveRef.current = false; };
  }, []);

  if (available !== true) return null;
  const number = new Intl.NumberFormat(i18n.language);
  return (
    <SettingsSection
      title={t('settings.about.storage.cloudSectionTitle')}
      action={(
        <Button variant="secondary" size="sm" compact onClick={() => void load()} disabled={refreshing} loading={refreshing}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden />
          {t('settings.about.storage.cloudRefreshButton')}
        </Button>
      )}
      caption={t('settings.about.storage.cloudHint')}
    >
      <SettingsCard>
        {failed && (
          <SettingsRow title={t('settings.about.storage.cloudFailed')} />
        )}
        {entries?.map(entry => {
          const usage = entry.usage;
          if (!usage) {
            return <SettingsRow key={entry.id} title={entry.name} hint={t('settings.about.storage.cloudUnsupported')} />;
          }
          const retained = usage.complete ? Math.max(0, usage.blobBytes - Math.min(usage.liveObjectBytes, usage.blobBytes)) : null;
          const hint = [
            `${t('settings.about.storage.cloudLiveLabel')} ${formatBytes(usage.liveObjectBytes)}`,
            ...(retained === null ? [] : [`${t('settings.about.storage.cloudRetainedLabel')} ${formatBytes(retained)}`]),
            `${t('settings.about.storage.cloudFilesLabel')} ${number.format(usage.liveFiles)} / ${number.format(usage.fileLimit)}`,
            ...(usage.tombstones > 0 ? [`${number.format(usage.tombstones)} ${t('settings.about.storage.cloudDeletedLabel')}`] : []),
            ...(usage.complete ? [] : [t('settings.about.storage.cloudPartial')]),
          ].join(' · ');
          return (
            <SettingsRow
              key={entry.id}
              title={entry.name}
              hint={hint}
              value={(
                // 右侧最大数字要有自己的名字：明细都有标签，总量不能只靠位置猜。
                <span className="flex items-baseline gap-1.5">
                  <span className="text-12 font-normal leading-[1.33] text-[var(--text-tertiary)]">{t('settings.about.storage.cloudTotalLabel')}</span>
                  <span className="tabular-nums">{formatBytes(usage.blobBytes)}</span>
                </span>
              )}
            />
          );
        })}
      </SettingsCard>
    </SettingsSection>
  );
}
