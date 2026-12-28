import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  BarChart3,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudDownload,
  CloudUpload,
  ExternalLink,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  Link2,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  CREATION_ARTIFACT_ROLES,
  CREATION_PLATFORM_PRESETS,
  formatCompactMetric,
  formatDurationSeconds,
  formatTemplateVersionPair,
  getFeedRatio,
  getFiveSecCompletionRate,
  getTwoSecBounceRate,
  platformDisplayLabel,
  platformsForKind,
  stagesForCreationKind,
  type CreationArtifactRole,
  type CreationLocalArtifact,
  type CreationPublicationStatus,
  type CreationPublicationWithLatest,
  type CreationSettings,
  type CreationStage,
  type CreationTemplate,
  type CreationWorkDetail as CreationWorkDetailData,
} from '@umeda/maker-shared/creation-studio';
import type { WorkItemSummary, WorkKnowledgeLink } from '@umeda/maker-shared/work-management';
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
import { WorkKnowledgeLinksSection } from '@/features/work-management/WorkKnowledgeLinksSection';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';
import { cn } from '@/lib/utils';
import { requestCloudStorage, useCloudStorageStatus } from '@/features/cloud-storage/client';
import { requestCreation } from './client';
import { CreationMetricChart } from './CreationMetricChart';
import { CreationSelect } from './CreationSelect';
import { templateColorVar } from './creationPalette';

interface CreationWorkDetailProps {
  detail: CreationWorkDetailData;
  settings: CreationSettings | null;
  templates?: CreationTemplate[];
  workProjects: WorkItemSummary[];
  workTasks: WorkItemSummary[];
  onClose: () => void;
  onOpenTemplate?: (templateId: string) => void;
  onOpenBlogEditor?: (workId: string) => void;
  onOpenCloudSettings?: () => void;
  onUpdated: () => Promise<void>;
  onDeleteWork: (workId: string, title: string) => void;
}

const PUB_STATUSES: CreationPublicationStatus[] = ['planned', 'draft', 'published', 'taken_down', 'archived'];

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes)) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export function CreationWorkDetail({
  detail,
  settings,
  templates = [],
  workProjects,
  workTasks,
  onClose,
  onOpenTemplate,
  onOpenBlogEditor,
  onOpenCloudSettings,
  onUpdated,
  onDeleteWork,
}: CreationWorkDetailProps) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { work, publications = [], snapshots_by_publication } = detail;
  const workArtifacts = work.artifacts ?? [];
  const workProductionMeta = work.production_meta ?? {};
  const workTags = work.tags ?? [];
  const knowledgeLinks = work.knowledge_links ?? [];

  const { available: cloudAvailable, status: cloudStatus } = useCloudStorageStatus();
  const cloudConnected = cloudStatus?.connected === true;
  const [transferringArtifactId, setTransferringArtifactId] = useState<string | null>(null);

  const [editingMeta, setEditingMeta] = useState(false);
  const [titleDraft, setTitleDraft] = useState(work.title);
  const [summaryDraft, setSummaryDraft] = useState(work.summary);
  const [tagsDraft, setTagsDraft] = useState(workTags.join(', '));
  const [savingMeta, setSavingMeta] = useState(false);

  // Links disclosure (collapsed by default; shows clean summary chips when linked)
  const [linksEditorOpen, setLinksEditorOpen] = useState(false);

  // Expanded snapshot tables by publication id
  const [expandedSnapshots, setExpandedSnapshots] = useState<Record<string, boolean>>({});

  // Confirmation dialog for deleting publication or unbinding artifact
  const [confirmAction, setConfirmAction] = useState<
    | { kind: 'publication'; id: string; label: string }
    | { kind: 'artifact'; id: string; label: string }
    | null
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Local artifact binding form
  const [artifactFormOpen, setArtifactFormOpen] = useState(false);
  const [artRole, setArtRole] = useState<CreationArtifactRole>('video');
  const [artLabel, setArtLabel] = useState('');
  const [artPath, setArtPath] = useState('');
  const [artVariant, setArtVariant] = useState('');
  const [savingArtifact, setSavingArtifact] = useState(false);

  const [coverPreviews, setCoverPreviews] = useState<Record<string, string>>({});

  // Publication form state
  const [pubFormOpen, setPubFormOpen] = useState(false);
  const [editingPubId, setEditingPubId] = useState<string | null>(null);
  const [pubPlatform, setPubPlatform] = useState<string>(platformsForKind(work.kind, settings)[0] ?? 'douyin');
  const [pubStatus, setPubStatus] = useState<CreationPublicationStatus>('published');
  const [pubTitle, setPubTitle] = useState(work.title);
  const [pubCaption, setPubCaption] = useState('');
  const [pubTags, setPubTags] = useState('');
  const [pubCoverVariant, setPubCoverVariant] = useState('');
  const [pubCollection, setPubCollection] = useState('');
  const [pubItemId, setPubItemId] = useState('');
  const [pubUrl, setPubUrl] = useState('');
  const [pubPublishedAt, setPubPublishedAt] = useState('');
  const [pubNotes, setPubNotes] = useState('');
  const [savingPub, setSavingPub] = useState(false);

  // Metric snapshot form state
  const [metricPubId, setMetricPubId] = useState<string | null>(null);
  const [metricViews, setMetricViews] = useState('');
  const [metricLikes, setMetricLikes] = useState('');
  const [metricComments, setMetricComments] = useState('');
  const [metricFavorites, setMetricFavorites] = useState('');
  const [metricShares, setMetricShares] = useState('');
  const [metricFollowers, setMetricFollowers] = useState('');
  const [metricCompletion, setMetricCompletion] = useState('');
  const [metricAvgSec, setMetricAvgSec] = useState('');
  const [metricCtr, setMetricCtr] = useState('');
  const [metricBounce2s, setMetricBounce2s] = useState('');
  const [metricComp5s, setMetricComp5s] = useState('');
  const [metricFeedRatio, setMetricFeedRatio] = useState('');
  const [metricNote, setMetricNote] = useState('');
  const [savingMetric, setSavingMetric] = useState(false);

  const orderedTemplateIds = useMemo(() => templates.map((tpl) => tpl.id), [templates]);
  const templateById = useMemo(() => new Map(templates.map((tpl) => [tpl.id, tpl])), [templates]);
  const linkedTemplate = work.template_id ? templateById.get(work.template_id) : undefined;
  const previousTemplate = work.previous_template_id ? templateById.get(work.previous_template_id) : undefined;
  const templatePairLabel = formatTemplateVersionPair(linkedTemplate?.version, previousTemplate?.version);
  const linkedProject = useMemo(
    () => (work.work_project_id ? workProjects.find((p) => p.id === work.work_project_id) : undefined),
    [workProjects, work.work_project_id],
  );
  const linkedTask = useMemo(
    () => (work.work_task_id ? workTasks.find((item) => item.id === work.work_task_id) : undefined),
    [workTasks, work.work_task_id],
  );

  useEffect(() => {
    setTitleDraft(work.title);
    setSummaryDraft(work.summary);
    setTagsDraft((work.tags ?? []).join(', '));
    setEditingMeta(false);
    setArtifactFormOpen(false);
    setPubFormOpen(false);
    setMetricPubId(null);
    setLinksEditorOpen(false);
  }, [work.id, work.updated_at]);

  useEffect(() => {
    let alive = true;
    setCoverPreviews({});
    const covers = (work.artifacts ?? []).filter((a) => a.role === 'cover' && a.exists !== false).slice(0, 6);
    for (const art of covers) {
      void requestCreation({ operation: 'read_artifact_preview', work_id: work.id, artifact_id: art.id })
        .then((res) => {
          if (alive && res.preview_data_url) {
            setCoverPreviews((prev) => ({ ...prev, [art.id]: res.preview_data_url as string }));
          }
        })
        .catch(() => {});
    }
    return () => { alive = false; };
  }, [work.id, work.artifacts]);

  const stages = useMemo(() => stagesForCreationKind(work.kind), [work.kind]);

  const availablePlatforms = useMemo(() => {
    const ids = new Set<string>([
      ...platformsForKind(work.kind, settings),
      ...CREATION_PLATFORM_PRESETS.map((p) => p.id),
      ...publications.map((p) => p.platform),
    ]);
    return [...ids];
  }, [work.kind, settings, publications]);

  const tasksForSelectedProject = useMemo(() => {
    if (!work.work_project_id) return workTasks;
    const matched = workTasks.filter((task) => task.project_ids?.includes(work.work_project_id!));
    return matched.length > 0 ? matched : workTasks;
  }, [workTasks, work.work_project_id]);

  const coverArtifacts = useMemo(() => workArtifacts.filter((a) => a.role === 'cover'), [workArtifacts]);

  const durationSec = typeof workProductionMeta.duration_sec === 'number'
    ? workProductionMeta.duration_sec
    : workArtifacts.find((a) => typeof a.duration_sec === 'number')?.duration_sec;

  const isArticle = work.kind === 'article';
  // Lifecycle-adaptive ordering: published/approved works (or works with publications) lead with Publications & Metrics
  const publicationsFirst = work.stage === 'published' || work.stage === 'approved' || publications.length > 0;

  const handleStageChange = async (nextStage: CreationStage) => {
    try {
      await requestCreation({ operation: 'upsert_work', work: { id: work.id, stage: nextStage } });
      await onUpdated();
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    }
  };

  const handleSaveMeta = async () => {
    if (!titleDraft.trim()) return;
    setSavingMeta(true);
    try {
      const tags = tagsDraft.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      await requestCreation({
        operation: 'upsert_work',
        work: { id: work.id, title: titleDraft.trim(), summary: summaryDraft, tags },
      });
      setEditingMeta(false);
      await onUpdated();
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    } finally {
      setSavingMeta(false);
    }
  };

  const stripExists = (art: CreationLocalArtifact) => {
    const copy = { ...art };
    delete copy.exists;
    return copy;
  };

  const handlePickAndBindArtifact = async (mode: 'file' | 'directory') => {
    try {
      const res = await requestCreation({ operation: 'pick_local_file', mode });
      if (!res.picked) return;
      const picked = res.picked;
      const nextArtifacts = [
        ...workArtifacts.map(stripExists),
        {
          role: picked.suggested_role,
          label: picked.name,
          path: picked.path,
          variant: picked.suggested_variant,
          device_hint: picked.device_hint,
          size_bytes: picked.size_bytes,
        },
      ];
      await requestCreation({ operation: 'upsert_work', work: { id: work.id, artifacts: nextArtifacts } });
      await onUpdated();
      toast.success(t('umedaCreation.artifacts.bound'));
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    }
  };

  const handleAddManualArtifact = async () => {
    if (!artPath.trim()) return;
    setSavingArtifact(true);
    try {
      const nextArtifacts = [
        ...workArtifacts.map(stripExists),
        {
          role: artRole,
          label: artLabel.trim() || undefined,
          path: artPath.trim(),
          variant: artVariant.trim() || null,
        },
      ];
      await requestCreation({ operation: 'upsert_work', work: { id: work.id, artifacts: nextArtifacts } });
      setArtifactFormOpen(false);
      setArtLabel('');
      setArtPath('');
      setArtVariant('');
      await onUpdated();
      toast.success(t('umedaCreation.artifacts.bound'));
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    } finally {
      setSavingArtifact(false);
    }
  };

  const handleOpenArtifact = async (art: CreationLocalArtifact, reveal: boolean) => {
    try {
      await requestCreation({ operation: 'open_artifact', work_id: work.id, artifact_id: art.id, reveal });
    } catch {
      toast.error(t('umedaCreation.errors.openLocalFailed'));
    }
  };

  const handleUploadArtifactToCloud = async (art: CreationLocalArtifact) => {
    if (!art.path || art.role === 'project_dir') return;
    if (!cloudConnected) {
      onOpenCloudSettings?.();
      return;
    }
    setTransferringArtifactId(art.id);
    try {
      const safeName = (art.path.split('/').pop() || art.label || art.id).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]/g, '_');
      const segment = work.series_id
        ? `${work.kind}/${work.series_id}/${work.slug || work.id}`
        : `${work.kind}/${work.id}`;
      const remotePath = `creation/${segment}/${safeName}`;
      const uploadRes = await requestCloudStorage({
        operation: 'upload_file',
        local_path: art.path,
        remote_path: remotePath,
        overwrite: true,
        skip_if_unchanged: true,
      });
      if (!uploadRes.upload?.ref) return;
      const nextArtifacts = workArtifacts.map((item) => {
        const rest = stripExists(item);
        return item.id === art.id ? { ...rest, cloud_ref: uploadRes.upload!.ref } : rest;
      });
      await requestCreation({ operation: 'upsert_work', work: { id: work.id, artifacts: nextArtifacts } });
      await onUpdated();
      toast.success(
        uploadRes.upload.skipped ? t('umedaCloudStorage.uploadSkipped') : t('umedaCloudStorage.uploadDone'),
      );
    } catch (error) {
      toast.error(extractIpcError(error)?.message || t('umedaCloudStorage.errors.transferFailed'));
    } finally {
      setTransferringArtifactId(null);
    }
  };

  const handlePullArtifactFromCloud = async (art: CreationLocalArtifact) => {
    if (!art.cloud_ref) return;
    if (!cloudConnected) {
      onOpenCloudSettings?.();
      return;
    }
    setTransferringArtifactId(art.id);
    try {
      const pickedRes = await requestCreation({ operation: 'pick_local_file', mode: 'directory' });
      if (!pickedRes.picked) return;
      const fileName = art.cloud_ref.remote_path.split('/').pop() || art.label || `${art.id}.bin`;
      const destPath = `${pickedRes.picked.path.replace(/\/+$/, '')}/${fileName}`;
      await requestCloudStorage({
        operation: 'download_file',
        ...(art.cloud_ref.object_id ? { object_id: art.cloud_ref.object_id } : {}),
        remote_path: art.cloud_ref.remote_path,
        local_path: destPath,
        skip_if_unchanged: true,
      });
      const nextArtifacts = workArtifacts.map((item) => {
        const rest = stripExists(item);
        return item.id === art.id ? { ...rest, path: destPath } : rest;
      });
      await requestCreation({ operation: 'upsert_work', work: { id: work.id, artifacts: nextArtifacts } });
      await onUpdated();
      toast.success(t('umedaCloudStorage.downloadDone'));
    } catch (error) {
      toast.error(extractIpcError(error)?.message || t('umedaCloudStorage.errors.transferFailed'));
    } finally {
      setTransferringArtifactId(null);
    }
  };

  const handleWorkLinkChange = async (patch: {
    work_project_id?: string | null;
    work_task_id?: string | null;
    template_id?: string | null;
    previous_template_id?: string | null;
  }) => {
    try {
      await requestCreation({ operation: 'upsert_work', work: { id: work.id, ...patch } });
      await onUpdated();
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    }
  };

  const handleKnowledgeLinksChange = async (nextLinks: WorkKnowledgeLink[]) => {
    try {
      await requestCreation({ operation: 'upsert_work', work: { id: work.id, knowledge_links: nextLinks } });
      await onUpdated();
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    }
  };

  const openNewPublicationForm = (platformPreset?: string) => {
    const chosenPlatform = platformPreset ?? platformsForKind(work.kind, settings)[0] ?? 'douyin';
    const presetMeta = CREATION_PLATFORM_PRESETS.find((p) => p.id === chosenPlatform);
    setEditingPubId(null);
    setPubPlatform(chosenPlatform);
    setPubStatus('published');
    setPubTitle(work.title);
    setPubCaption('');
    setPubTags(workTags.join(', '));
    setPubCoverVariant(presetMeta?.defaultCoverVariant ?? '');
    setPubCollection(work.series_title ?? '');
    setPubItemId('');
    setPubUrl('');
    setPubPublishedAt(new Date().toISOString().slice(0, 16));
    setPubNotes('');
    setPubFormOpen(true);
  };

  const openEditPublicationForm = (pub: CreationPublicationWithLatest) => {
    setEditingPubId(pub.id);
    setPubPlatform(pub.platform);
    setPubStatus(pub.status);
    setPubTitle(pub.platform_title || work.title);
    setPubCaption(pub.caption);
    setPubTags(pub.tags.join(', '));
    setPubCoverVariant(pub.cover_variant ?? '');
    setPubCollection(pub.collection_name ?? '');
    setPubItemId(pub.platform_item_id ?? '');
    setPubUrl(pub.platform_url ?? '');
    setPubPublishedAt(pub.published_at ? new Date(pub.published_at).toISOString().slice(0, 16) : '');
    setPubNotes(pub.notes);
    setPubFormOpen(true);
  };

  const handleSavePublication = async () => {
    if (!pubPlatform.trim()) return;
    setSavingPub(true);
    try {
      const parsedTime = pubPublishedAt ? Date.parse(pubPublishedAt) : null;
      await requestCreation({
        operation: 'upsert_publication',
        publication: {
          ...(editingPubId ? { id: editingPubId } : {}),
          work_id: work.id,
          platform: pubPlatform.trim(),
          status: pubStatus,
          platform_title: pubTitle.trim() || work.title,
          caption: pubCaption,
          tags: pubTags.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
          cover_variant: pubCoverVariant.trim() || null,
          collection_name: pubCollection.trim() || null,
          platform_item_id: pubItemId.trim() || null,
          platform_url: pubUrl.trim() || null,
          published_at: parsedTime && Number.isFinite(parsedTime) ? parsedTime : null,
          notes: pubNotes,
        },
      });
      setPubFormOpen(false);
      await onUpdated();
      toast.success(t('umedaCreation.publication.saved'));
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    } finally {
      setSavingPub(false);
    }
  };

  const handleConfirmPendingAction = async () => {
    if (!confirmAction) return;
    setConfirmBusy(true);
    try {
      if (confirmAction.kind === 'publication') {
        await requestCreation({ operation: 'delete_publication', id: confirmAction.id });
      } else {
        const nextArtifacts = workArtifacts.filter((a) => a.id !== confirmAction.id).map(stripExists);
        await requestCreation({ operation: 'upsert_work', work: { id: work.id, artifacts: nextArtifacts } });
      }
      setConfirmAction(null);
      await onUpdated();
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    } finally {
      setConfirmBusy(false);
    }
  };

  const openMetricForm = (pubId: string) => {
    setMetricPubId(pubId);
    setMetricViews('');
    setMetricLikes('');
    setMetricComments('');
    setMetricFavorites('');
    setMetricShares('');
    setMetricFollowers('');
    setMetricCompletion('');
    setMetricAvgSec('');
    setMetricCtr('');
    setMetricBounce2s('');
    setMetricComp5s('');
    setMetricFeedRatio('');
    setMetricNote('');
  };

  const handleSaveMetric = async () => {
    if (!metricPubId) return;
    const parseOptNum = (v: string): number | null => {
      const trimmed = v.trim();
      if (!trimmed) return null;
      const n = Number(trimmed);
      return Number.isFinite(n) ? n : null;
    };
    const extra: Record<string, number | string | null> = {};
    const b2 = parseOptNum(metricBounce2s);
    const c5 = parseOptNum(metricComp5s);
    const feed = parseOptNum(metricFeedRatio);
    if (b2 !== null) extra.two_sec_bounce_rate = b2;
    if (c5 !== null) extra.five_sec_completion_rate = c5;
    if (feed !== null) extra.feed_ratio = feed;
    setSavingMetric(true);
    try {
      await requestCreation({
        operation: 'record_metrics',
        entries: [
          {
            publication_id: metricPubId,
            views: parseOptNum(metricViews),
            likes: parseOptNum(metricLikes),
            comments: parseOptNum(metricComments),
            favorites: parseOptNum(metricFavorites),
            shares: parseOptNum(metricShares),
            new_followers: parseOptNum(metricFollowers),
            completion_rate: parseOptNum(metricCompletion),
            avg_watch_sec: parseOptNum(metricAvgSec),
            ctr: parseOptNum(metricCtr),
            ...(Object.keys(extra).length > 0 ? { platform_extra: extra } : {}),
            note: metricNote.trim(),
            source: 'manual',
          },
        ],
      });
      setMetricPubId(null);
      await onUpdated();
      toast.success(t('umedaCreation.metrics.saved'));
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    } finally {
      setSavingMetric(false);
    }
  };

  /* ── Section 1: Publications & Metrics (flat surface, 1 card per pub, borderless stat grid) ── */
  const publicationsSection = (
    <section className="border-t border-[var(--border-default)] pt-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-13 font-semibold text-[var(--text-primary)]">
          {t('umedaCreation.publication.sectionTitle')}
          {publications.length > 0 && (
            <span className="ml-1.5 text-11 font-normal text-[var(--text-tertiary)] tabular-nums">
              ({publications.length})
            </span>
          )}
        </h3>
        <Button size="xs" variant="secondary" compact onClick={() => openNewPublicationForm()}>
          <Plus size={12} aria-hidden="true" />
          {t('umedaCreation.publication.add')}
        </Button>
      </div>

      {pubFormOpen && (
        <div className="mb-4 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3.5">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-11 text-[var(--text-tertiary)]">{t('umedaCreation.publication.platform')}</label>
              <CreationSelect
                size="sm"
                className="w-full"
                label={t('umedaCreation.publication.platform')}
                value={pubPlatform}
                onValueChange={setPubPlatform}
                options={availablePlatforms.map((pl) => ({
                  value: pl,
                  label: platformDisplayLabel(pl, i18n.language),
                }))}
              />
            </div>
            <div>
              <label className="mb-1 block text-11 text-[var(--text-tertiary)]">{t('umedaCreation.publication.status')}</label>
              <CreationSelect
                size="sm"
                className="w-full"
                label={t('umedaCreation.publication.status')}
                value={pubStatus}
                onValueChange={(next) => setPubStatus(next as CreationPublicationStatus)}
                options={PUB_STATUSES.map((st) => ({
                  value: st,
                  label: t(`umedaCreation.pubStatus.${st}`),
                }))}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-11 text-[var(--text-tertiary)]">{t('umedaCreation.publication.platformTitle')}</label>
              <Input value={pubTitle} onChange={setPubTitle} />
            </div>
            <div>
              <label className="mb-1 block text-11 text-[var(--text-tertiary)]">{t('umedaCreation.publication.platformUrl')}</label>
              <Input value={pubUrl} onChange={setPubUrl} placeholder="https://..." />
            </div>
            <div>
              <label className="mb-1 block text-11 text-[var(--text-tertiary)]">{t('umedaCreation.publication.platformItemId')}</label>
              <Input value={pubItemId} onChange={setPubItemId} placeholder="aweme_id / BV..." />
            </div>
            <div>
              <label className="mb-1 block text-11 text-[var(--text-tertiary)]">{t('umedaCreation.publication.coverVariant')}</label>
              <Input value={pubCoverVariant} onChange={setPubCoverVariant} placeholder="3x4 / 4x3" />
            </div>
            <div>
              <label className="mb-1 block text-11 text-[var(--text-tertiary)]">{t('umedaCreation.publication.publishedAt')}</label>
              <Input type="datetime-local" value={pubPublishedAt} onChange={setPubPublishedAt} />
            </div>
            <div>
              <label className="mb-1 block text-11 text-[var(--text-tertiary)]">{t('umedaCreation.publication.collection')}</label>
              <Input value={pubCollection} onChange={setPubCollection} />
            </div>
            <div>
              <label className="mb-1 block text-11 text-[var(--text-tertiary)]">{t('umedaCreation.publication.tags')}</label>
              <Input value={pubTags} onChange={setPubTags} placeholder="tag1, tag2" />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-11 text-[var(--text-tertiary)]">{t('umedaCreation.publication.notes')}</label>
              <Textarea rows={2} value={pubNotes} onChange={setPubNotes} />
            </div>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <Button size="xs" compact disabled={savingPub} onClick={() => { void handleSavePublication(); }}>
              {t('umedaCreation.save')}
            </Button>
            <Button size="xs" variant="secondary" compact onClick={() => setPubFormOpen(false)}>
              {t('umedaCreation.cancel')}
            </Button>
          </div>
        </div>
      )}

      {publications.length === 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 py-1">
          {platformsForKind(work.kind, settings).map((pl) => (
            <Button key={pl} size="xs" variant="secondary" compact onClick={() => openNewPublicationForm(pl)}>
              <Plus size={11} aria-hidden="true" />
              {platformDisplayLabel(pl, i18n.language)}
            </Button>
          ))}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {publications.map((pub) => {
            const snaps = snapshots_by_publication[pub.id] ?? [];
            const latest = pub.latest_metrics;
            const showSnaps = expandedSnapshots[pub.id] === true;
            const platformName = platformDisplayLabel(pub.platform, i18n.language);
            const statItems: Array<{ label: string; value: string }> = latest
              ? [
                  {
                    label: isArticle ? t('umedaCreation.metrics.reads') : t('umedaCreation.metrics.videoViews'),
                    value: formatCompactMetric(latest.views),
                  },
                  ...(getTwoSecBounceRate(latest) !== null
                    ? [{ label: t('umedaCreation.metrics.twoSecBounce'), value: `${getTwoSecBounceRate(latest)}%` }]
                    : []),
                  ...(getFiveSecCompletionRate(latest) !== null
                    ? [{ label: t('umedaCreation.metrics.fiveSecCompletion'), value: `${getFiveSecCompletionRate(latest)}%` }]
                    : []),
                  ...(getFeedRatio(latest) !== null
                    ? [{ label: t('umedaCreation.metrics.feedRatio'), value: `${getFeedRatio(latest)}%` }]
                    : []),
                  ...(latest.completion_rate !== null
                    ? [{
                        label: isArticle ? t('umedaCreation.metrics.readCompletion') : t('umedaCreation.metrics.completion'),
                        value: `${latest.completion_rate}%`,
                      }]
                    : []),
                  { label: t('umedaCreation.metrics.likes'), value: formatCompactMetric(latest.likes) },
                  { label: t('umedaCreation.metrics.favorites'), value: formatCompactMetric(latest.favorites) },
                  { label: t('umedaCreation.metrics.newFollowers'), value: formatCompactMetric(latest.new_followers) },
                ]
              : [];

            return (
              <div key={pub.id} className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="rounded-full bg-[var(--surface-chip)] px-2.5 py-0.5 text-11 font-semibold text-[var(--text-primary)]">
                      {platformName}
                    </span>
                    {pub.status !== 'published' && (
                      <span className="text-11 text-[var(--text-secondary)]">
                        {t(`umedaCreation.pubStatus.${pub.status}`)}
                      </span>
                    )}
                    {pub.published_at && (
                      <span className="text-11 text-[var(--text-tertiary)] tabular-nums">
                        {new Date(pub.published_at).toLocaleDateString()}
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Button size="xs" variant="secondary" compact onClick={() => openMetricForm(pub.id)}>
                      <BarChart3 size={11} aria-hidden="true" />
                      {t('umedaCreation.metrics.record')}
                    </Button>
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
                        <DropdownMenuItem onSelect={() => openEditPublicationForm(pub)}>
                          <Pencil size={13} className="mr-2" aria-hidden="true" />
                          {t('umedaCreation.edit')}
                        </DropdownMenuItem>
                        {pub.platform_url && (
                          <DropdownMenuItem onSelect={() => { void window.electronAPI?.openExternal?.(pub.platform_url!); }}>
                            <ExternalLink size={13} className="mr-2" aria-hidden="true" />
                            {t('umedaCreation.artifacts.open')}
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="danger"
                          onSelect={() => setConfirmAction({ kind: 'publication', id: pub.id, label: platformName })}
                        >
                          <Trash2 size={13} className="mr-2" aria-hidden="true" />
                          {t('umedaCreation.delete')}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>

                {pub.platform_title && pub.platform_title !== work.title && (
                  <div className="mt-2 text-13 font-medium text-[var(--text-primary)] [overflow-wrap:anywhere]">
                    {pub.platform_title}
                  </div>
                )}
                {pub.platform_url && (
                  <a
                    href={pub.platform_url}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1 inline-flex max-w-full items-center gap-1 text-11 text-[var(--accent-emphasis)] hover:underline"
                  >
                    <ExternalLink size={10} className="shrink-0" aria-hidden="true" />
                    <span className="truncate">{pub.platform_url}</span>
                  </a>
                )}
                {pub.notes && <p className="mt-1 text-12 text-[var(--text-secondary)]">{pub.notes}</p>}

                {/* Borderless Typographic Stat Grid (eliminates card-inside-card) */}
                {statItems.length > 0 && (
                  <div className="mt-3 grid grid-cols-4 gap-x-3 gap-y-2.5 border-t border-[var(--border-default)] pt-3 tabular-nums">
                    {statItems.map((item) => (
                      <div key={item.label} className="min-w-0">
                        <div className="text-14 font-semibold text-[var(--text-primary)]">{item.value}</div>
                        <div className="truncate text-10 text-[var(--text-tertiary)]">{item.label}</div>
                      </div>
                    ))}
                  </div>
                )}

                {metricPubId === pub.id && (
                  <div className="mt-3 rounded-lg border border-[var(--border-default)] bg-[var(--surface)] p-3">
                    <div className="mb-2 text-12 font-medium text-[var(--text-primary)]">{t('umedaCreation.metrics.recordTitle')}</div>
                    <div className="grid grid-cols-3 gap-2">
                      <Input value={metricViews} onChange={setMetricViews} placeholder={isArticle ? t('umedaCreation.metrics.reads') : t('umedaCreation.metrics.videoViews')} />
                      <Input value={metricLikes} onChange={setMetricLikes} placeholder={t('umedaCreation.metrics.likes')} />
                      <Input value={metricComments} onChange={setMetricComments} placeholder={t('umedaCreation.metrics.comments')} />
                      <Input value={metricFavorites} onChange={setMetricFavorites} placeholder={t('umedaCreation.metrics.favorites')} />
                      <Input value={metricShares} onChange={setMetricShares} placeholder={t('umedaCreation.metrics.shares')} />
                      <Input value={metricFollowers} onChange={setMetricFollowers} placeholder={t('umedaCreation.metrics.newFollowers')} />
                      {!isArticle && (
                        <>
                          <Input value={metricBounce2s} onChange={setMetricBounce2s} placeholder={t('umedaCreation.metrics.twoSecBouncePlaceholder')} />
                          <Input value={metricComp5s} onChange={setMetricComp5s} placeholder={t('umedaCreation.metrics.fiveSecCompletionPlaceholder')} />
                          <Input value={metricFeedRatio} onChange={setMetricFeedRatio} placeholder={t('umedaCreation.metrics.feedRatioPlaceholder')} />
                        </>
                      )}
                      <Input value={metricCompletion} onChange={setMetricCompletion} placeholder={t('umedaCreation.metrics.completionPlaceholder')} />
                      <Input value={metricAvgSec} onChange={setMetricAvgSec} placeholder={t('umedaCreation.metrics.avgWatchPlaceholder')} />
                      <Input value={metricCtr} onChange={setMetricCtr} placeholder={t('umedaCreation.metrics.ctrPlaceholder')} />
                    </div>
                    <Input
                      className="mt-2"
                      value={metricNote}
                      onChange={setMetricNote}
                      placeholder={t('umedaCreation.metrics.notePlaceholder')}
                    />
                    <div className="mt-2 flex items-center gap-2">
                      <Button size="xs" compact disabled={savingMetric} onClick={() => { void handleSaveMetric(); }}>
                        {t('umedaCreation.save')}
                      </Button>
                      <Button size="xs" variant="secondary" compact onClick={() => setMetricPubId(null)}>
                        {t('umedaCreation.cancel')}
                      </Button>
                    </div>
                  </div>
                )}

                {snaps.length >= 2 && (
                  <div className="mt-3">
                    <CreationMetricChart
                      snapshots={snaps}
                      viewsLabel={t('umedaCreation.metrics.viewsTrend')}
                      completionLabel={isArticle ? t('umedaCreation.metrics.readCompletion') : t('umedaCreation.metrics.completion')}
                      fiveSecLabel={t('umedaCreation.metrics.fiveSecCompletion')}
                      twoSecLabel={t('umedaCreation.metrics.twoSecBounce')}
                    />
                  </div>
                )}

                {snaps.length > 0 && (
                  <div className="mt-2.5 border-t border-[var(--border-default)] pt-2">
                    <button
                      type="button"
                      onClick={() => setExpandedSnapshots((prev) => ({ ...prev, [pub.id]: !prev[pub.id] }))}
                      className="inline-flex items-center gap-1 text-11 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                    >
                      {showSnaps ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                      <span>{t('umedaCreation.metrics.snapshotHistoryCount', { count: snaps.length })}</span>
                    </button>
                    {showSnaps && (
                      <div className="mt-1.5 overflow-x-auto">
                        <table className="w-full text-left text-11 text-[var(--text-secondary)] tabular-nums">
                          <thead>
                            <tr className="border-b border-[var(--border-default)] text-[var(--text-tertiary)]">
                              <th className="py-1 pr-2 font-normal">{t('umedaCreation.metrics.capturedAt')}</th>
                              <th className="py-1 pr-2 font-normal">{isArticle ? t('umedaCreation.metrics.reads') : t('umedaCreation.metrics.videoViews')}</th>
                              <th className="py-1 pr-2 font-normal">{isArticle ? t('umedaCreation.metrics.readCompletion') : t('umedaCreation.metrics.completion')}</th>
                              <th className="py-1 pr-2 font-normal">{t('umedaCreation.metrics.likes')}</th>
                              <th className="py-1 font-normal">{t('umedaCreation.metrics.source')}</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-default)]">
                            {[...snaps].reverse().slice(0, 8).map((snap) => (
                              <tr key={snap.id}>
                                <td className="whitespace-nowrap py-1 pr-2">
                                  {new Date(snap.captured_at).toLocaleString()}
                                  {snap.hours_since_publish !== null && (
                                    <span className="ml-1 text-[var(--text-tertiary)]">(+{snap.hours_since_publish}h)</span>
                                  )}
                                </td>
                                <td className="py-1 pr-2 font-medium text-[var(--text-primary)]">{formatCompactMetric(snap.views)}</td>
                                <td className="py-1 pr-2">{snap.completion_rate !== null ? `${snap.completion_rate}%` : '—'}</td>
                                <td className="py-1 pr-2">{formatCompactMetric(snap.likes)}</td>
                                <td className="py-1 text-[var(--text-tertiary)]">
                                  {snap.source === 'agent_capture' ? 'Agent' : t('umedaCreation.metrics.manualSource')}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );

  /* ── Section 2: Entity Files (single [+ 绑定] menu, clean rows without cramped 4-button sprawl) ── */
  const artifactsSection = (
    <section className="border-t border-[var(--border-default)] pt-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="flex items-center gap-1.5 text-13 font-semibold text-[var(--text-primary)]">
            <Paperclip size={13} aria-hidden="true" />
            {t('umedaCreation.artifacts.title')}
          </h3>
          {typeof durationSec === 'number' && (
            <span className="text-11 text-[var(--text-tertiary)] tabular-nums">
              {formatDurationSeconds(durationSec)}
            </span>
          )}
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="xs" variant="secondary" compact>
              <Plus size={12} aria-hidden="true" />
              {t('umedaCreation.artifacts.bindMenu')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => { void handlePickAndBindArtifact('file'); }}>
              <FilePlus2 size={13} className="mr-2" aria-hidden="true" />
              {t('umedaCreation.artifacts.bindFile')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => { void handlePickAndBindArtifact('directory'); }}>
              <FolderPlus size={13} className="mr-2" aria-hidden="true" />
              {t('umedaCreation.artifacts.bindDir')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setArtifactFormOpen((v) => !v)}>
              <Plus size={13} className="mr-2" aria-hidden="true" />
              {t('umedaCreation.artifacts.manualPath')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {artifactFormOpen && (
        <div className="mb-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <CreationSelect
              size="md"
              className="w-full"
              label={t('umedaCreation.artifacts.title')}
              value={artRole}
              onValueChange={(next) => setArtRole(next as CreationArtifactRole)}
              options={CREATION_ARTIFACT_ROLES.map((role) => ({
                value: role,
                label: t(`umedaCreation.artifactRole.${role}`),
              }))}
            />
            <Input value={artLabel} onChange={setArtLabel} placeholder={t('umedaCreation.artifacts.labelPlaceholder')} />
            <Input value={artVariant} onChange={setArtVariant} placeholder={t('umedaCreation.artifacts.variantPlaceholder')} />
            <Input
              className="sm:col-span-3"
              value={artPath}
              onChange={setArtPath}
              placeholder="/path/to/file-or-directory"
            />
          </div>
          <div className="mt-2 flex items-center gap-2">
            <Button size="xs" compact disabled={savingArtifact || !artPath.trim()} onClick={() => { void handleAddManualArtifact(); }}>
              {t('umedaCreation.save')}
            </Button>
            <Button size="xs" variant="secondary" compact onClick={() => setArtifactFormOpen(false)}>
              {t('umedaCreation.cancel')}
            </Button>
          </div>
        </div>
      )}

      {coverArtifacts.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-2">
          {coverArtifacts.map((art) => (
            <button
              key={art.id}
              type="button"
              disabled={art.exists === false}
              onClick={() => { void handleOpenArtifact(art, true); }}
              className="overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] text-left hover:border-[var(--accent-emphasis)] disabled:opacity-60"
            >
              {coverPreviews[art.id] ? (
                <img src={coverPreviews[art.id]} alt={art.label} className="h-20 w-auto max-w-[140px] object-cover" />
              ) : (
                <div className="flex h-20 w-24 items-center justify-center px-2 text-center text-11 text-[var(--text-tertiary)]">
                  {art.variant || art.label}
                </div>
              )}
              <div className="border-t border-[var(--border-default)] px-2 py-0.5 text-11 text-[var(--text-secondary)]">
                {art.variant || art.label}
              </div>
            </button>
          ))}
        </div>
      )}

      {workArtifacts.length === 0 ? (
        <p className="text-12 text-[var(--text-tertiary)]">{t('umedaCreation.artifacts.emptyShort')}</p>
      ) : (
        <ul className="divide-y divide-[var(--border-default)] rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)]">
          {workArtifacts.map((art) => {
            const localReady = art.exists !== false && Boolean(art.path);
            const sizeLabel = formatBytes(art.size_bytes);

            return (
              <li key={art.id} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                <button
                  type="button"
                  disabled={!localReady}
                  onClick={() => { if (localReady) void handleOpenArtifact(art, false); }}
                  className={cn(
                    'min-w-0 flex-1 text-left',
                    localReady ? 'cursor-pointer hover:opacity-85' : 'cursor-default',
                  )}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-10 font-medium text-[var(--text-secondary)]">
                      {t(`umedaCreation.artifactRole.${art.role}`)}
                    </span>
                    <span className="min-w-0 truncate text-12 font-medium text-[var(--text-primary)]" title={art.label}>
                      {art.label}
                    </span>
                    {art.variant && (
                      <span className="shrink-0 text-10 text-[var(--text-tertiary)]">{art.variant}</span>
                    )}
                    {sizeLabel && (
                      <span className="shrink-0 text-11 text-[var(--text-tertiary)] tabular-nums">{sizeLabel}</span>
                    )}
                    {art.cloud_ref && (
                      <span className="inline-flex shrink-0 items-center gap-0.5 text-10 text-[var(--text-secondary)]">
                        <Cloud size={10} aria-hidden="true" />
                        Drive
                      </span>
                    )}
                    {art.exists === false && (
                      <span className="shrink-0 rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-10 text-[var(--text-tertiary)]">
                        {art.device_hint
                          ? t('umedaCreation.artifacts.otherDevice', { device: art.device_hint })
                          : t('umedaCreation.artifacts.notOnThisDevice')}
                      </span>
                    )}
                  </div>
                  {art.path && (
                    <div className="mt-0.5 truncate text-11 text-[var(--text-tertiary)]" title={art.path}>
                      {art.path}
                    </div>
                  )}
                </button>

                <div className="flex shrink-0 items-center gap-1">
                  {localReady && (
                    <Button size="xs" variant="secondary" tone="quiet" compact onClick={() => { void handleOpenArtifact(art, true); }}>
                      <FolderOpen size={11} aria-hidden="true" />
                      {t('umedaCreation.artifacts.reveal')}
                    </Button>
                  )}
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
                      {localReady && (
                        <>
                          <DropdownMenuItem onSelect={() => { void handleOpenArtifact(art, false); }}>
                            <ExternalLink size={13} className="mr-2" aria-hidden="true" />
                            {t('umedaCreation.artifacts.open')}
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => { void handleOpenArtifact(art, true); }}>
                            <FolderOpen size={13} className="mr-2" aria-hidden="true" />
                            {t('umedaCreation.artifacts.reveal')}
                          </DropdownMenuItem>
                          {cloudAvailable && art.role !== 'project_dir' && (
                            <DropdownMenuItem
                              disabled={transferringArtifactId === art.id}
                              onSelect={() => { void handleUploadArtifactToCloud(art); }}
                            >
                              <CloudUpload size={13} className="mr-2" aria-hidden="true" />
                              {cloudConnected
                                ? (art.cloud_ref ? t('umedaCloudStorage.reupload') : t('umedaCloudStorage.upload'))
                                : t('umedaCreation.cloudStorageMenu')}
                            </DropdownMenuItem>
                          )}
                        </>
                      )}
                      {art.exists === false && art.cloud_ref && cloudAvailable && (
                        <DropdownMenuItem
                          disabled={transferringArtifactId === art.id}
                          onSelect={() => { void handlePullArtifactFromCloud(art); }}
                        >
                          <CloudDownload size={13} className="mr-2" aria-hidden="true" />
                          {t('umedaCloudStorage.pullLocal')}
                        </DropdownMenuItem>
                      )}
                      {art.cloud_ref?.web_url && (
                        <DropdownMenuItem onSelect={() => { void window.electronAPI?.openExternal?.(art.cloud_ref!.web_url!); }}>
                          <Cloud size={13} className="mr-2" aria-hidden="true" />
                          {t('umedaCloudStorage.openInDrive')}
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="danger"
                        onSelect={() => setConfirmAction({ kind: 'artifact', id: art.id, label: art.label })}
                      >
                        <Trash2 size={13} className="mr-2" aria-hidden="true" />
                        {t('umedaCreation.delete')}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );

  /* ── Section 3: Collapsible Work Management, Template & KOS Links ── */
  const hasAnyLink = Boolean(
    work.template_id || work.work_project_id || work.work_task_id || knowledgeLinks.length > 0,
  );
  const linksSection = (
    <section className="border-t border-[var(--border-default)] pt-5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-13 font-semibold text-[var(--text-primary)]">
          <Link2 size={13} aria-hidden="true" />
          {t('umedaCreation.links.title')}
        </h3>
        <Button
          size="xs"
          variant="secondary"
          tone="quiet"
          compact
          aria-expanded={linksEditorOpen}
          onClick={() => setLinksEditorOpen((v) => !v)}
        >
          {linksEditorOpen ? t('umedaCreation.links.doneEditing') : t('umedaCreation.links.manage')}
        </Button>
      </div>

      {!linksEditorOpen ? (
        hasAnyLink ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {linkedTemplate && (
              <button
                type="button"
                onClick={() => { if (onOpenTemplate) onOpenTemplate(linkedTemplate.id); }}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-chip)] px-2.5 py-1 text-11 text-[var(--text-primary)] hover:bg-[var(--surface-hover-soft)]"
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: templateColorVar(linkedTemplate.id, orderedTemplateIds) }}
                  aria-hidden="true"
                />
                <span>{templatePairLabel || linkedTemplate.version} · {linkedTemplate.title}</span>
              </button>
            )}
            {linkedProject && (
              <button
                type="button"
                onClick={() => navigate(`/work?item=${encodeURIComponent(linkedProject.id)}`)}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-chip)] px-2.5 py-1 text-11 text-[var(--text-primary)] hover:bg-[var(--surface-hover-soft)]"
              >
                <span className="truncate max-w-[180px]">{linkedProject.title}</span>
                <ExternalLink size={10} className="text-[var(--text-tertiary)]" aria-hidden="true" />
              </button>
            )}
            {linkedTask && (
              <button
                type="button"
                onClick={() => navigate(`/work?item=${encodeURIComponent(linkedTask.id)}`)}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-chip)] px-2.5 py-1 text-11 text-[var(--text-primary)] hover:bg-[var(--surface-hover-soft)]"
              >
                <span className="truncate max-w-[180px]">{linkedTask.title}</span>
                <ExternalLink size={10} className="text-[var(--text-tertiary)]" aria-hidden="true" />
              </button>
            )}
            {knowledgeLinks.length > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-chip)] px-2.5 py-1 text-11 text-[var(--text-secondary)]">
                KOS · {knowledgeLinks.length}
              </span>
            )}
          </div>
        ) : (
          <p className="mt-1.5 text-12 text-[var(--text-tertiary)]">{t('umedaCreation.links.unlinked')}</p>
        )
      ) : (
        <div className="mt-3 flex flex-col gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3.5">
          {templates.length > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                  {t('umedaCreation.links.template')}
                </label>
                <CreationSelect
                  size="sm"
                  className="w-full"
                  label={t('umedaCreation.links.template')}
                  value={work.template_id ?? ''}
                  onValueChange={(next) => { void handleWorkLinkChange({ template_id: next || null }); }}
                  options={[
                    { value: '', label: t('umedaCreation.links.unlinked') },
                    ...templates.map((tpl) => ({
                      value: tpl.id,
                      label: `${tpl.version} · ${tpl.title}`,
                    })),
                  ]}
                />
              </div>
              <div>
                <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                  {t('umedaCreation.links.previousTemplate')}
                </label>
                <CreationSelect
                  size="sm"
                  className="w-full"
                  label={t('umedaCreation.links.previousTemplate')}
                  value={work.previous_template_id ?? ''}
                  onValueChange={(next) => { void handleWorkLinkChange({ previous_template_id: next || null }); }}
                  options={[
                    { value: '', label: t('umedaCreation.links.none') },
                    ...templates
                      .filter((tpl) => tpl.id !== work.template_id)
                      .map((tpl) => ({
                        value: tpl.id,
                        label: `${tpl.version} · ${tpl.title}`,
                      })),
                  ]}
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                {t('umedaCreation.links.workProject')}
              </label>
              <CreationSelect
                size="sm"
                className="w-full"
                label={t('umedaCreation.links.workProject')}
                value={work.work_project_id ?? ''}
                onValueChange={(next) => { void handleWorkLinkChange({ work_project_id: next || null }); }}
                options={[
                  { value: '', label: t('umedaCreation.links.unlinked') },
                  ...workProjects.map((project) => ({
                    value: project.id,
                    label: project.title,
                  })),
                ]}
              />
            </div>
            <div>
              <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                {t('umedaCreation.links.workTask')}
              </label>
              <CreationSelect
                size="sm"
                className="w-full"
                label={t('umedaCreation.links.workTask')}
                value={work.work_task_id ?? ''}
                onValueChange={(next) => { void handleWorkLinkChange({ work_task_id: next || null }); }}
                options={[
                  { value: '', label: t('umedaCreation.links.unlinked') },
                  ...tasksForSelectedProject.map((task) => ({
                    value: task.id,
                    label: task.title,
                  })),
                ]}
              />
            </div>
          </div>

          <div className="border-t border-[var(--border-default)] pt-3">
            <WorkKnowledgeLinksSection
              links={knowledgeLinks}
              disabled={false}
              onChange={handleKnowledgeLinksChange}
            />
          </div>
        </div>
      )}
    </section>
  );

  return (
    <div className="flex flex-col gap-5 p-6">
      {/* Compact Header: Row 1 = meta + controls; Row 2 = full-width heading (zero orphan wrapping!) */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-12 text-[var(--text-tertiary)]">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-12 text-[var(--text-secondary)] hover:bg-[var(--surface-hover-soft)] xl:hidden"
            >
              <ArrowLeft size={13} aria-hidden="true" />
              {t('umedaCreation.back')}
            </button>
            {work.series_title && <span className="truncate text-[var(--text-secondary)]" title={work.series_title}>{work.series_title}</span>}
            {work.slug && (
              <>
                {work.series_title && <span aria-hidden="true">·</span>}
                <span className="tabular-nums">{work.slug}</span>
              </>
            )}
            {templatePairLabel && (
              <>
                {(work.series_title || work.slug) && <span aria-hidden="true">·</span>}
                <button
                  type="button"
                  onClick={() => { if (work.template_id && onOpenTemplate) onOpenTemplate(work.template_id); }}
                  className="inline-flex items-center gap-1 text-12 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] tabular-nums"
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: templateColorVar(work.template_id, orderedTemplateIds) }}
                    aria-hidden="true"
                  />
                  {templatePairLabel}
                </button>
              </>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {isArticle && onOpenBlogEditor && (
              <Button
                size="xs"
                variant="secondary"
                compact
                onClick={() => onOpenBlogEditor(work.id)}
              >
                <Pencil size={11} aria-hidden="true" />
                {t('umedaCreation.blog.openEditor')}
              </Button>
            )}
            <CreationSelect
              size="xs"
              label={t('umedaCreation.stage.label')}
              value={work.stage}
              onValueChange={(next) => { void handleStageChange(next as CreationStage); }}
              options={stages.map((st) => ({
                value: st,
                label: t(`umedaCreation.stage.${st}`, { defaultValue: st }),
              }))}
              className="min-w-[84px]"
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="secondary"
                  tone="quiet"
                  compact
                  aria-label={t('umedaCreation.templates.moreActions')}
                  className="w-7 px-0"
                >
                  <MoreHorizontal size={15} aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setEditingMeta(true)}>
                  <Pencil size={13} className="mr-2" aria-hidden="true" />
                  {t('umedaCreation.edit')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="danger" onSelect={() => onDeleteWork(work.id, work.title)}>
                  <Trash2 size={13} className="mr-2" aria-hidden="true" />
                  {t('umedaCreation.delete')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              size="sm"
              variant="secondary"
              tone="quiet"
              compact
              aria-label={t('umedaCreation.close')}
              title={t('umedaCreation.close')}
              className="w-7 px-0"
              onClick={onClose}
            >
              <X size={15} aria-hidden="true" />
            </Button>
          </div>
        </div>

        {editingMeta ? (
          <div className="mt-1 flex flex-col gap-2">
            <Input value={titleDraft} onChange={setTitleDraft} placeholder={t('umedaCreation.form.titlePlaceholder')} />
            <Textarea rows={3} value={summaryDraft} onChange={setSummaryDraft} placeholder={t('umedaCreation.form.summaryPlaceholder')} />
            <Input value={tagsDraft} onChange={setTagsDraft} placeholder={t('umedaCreation.form.tagsPlaceholder')} />
            <div className="flex items-center gap-2">
              <Button size="xs" compact disabled={savingMeta || !titleDraft.trim()} onClick={() => { void handleSaveMeta(); }}>
                {t('umedaCreation.save')}
              </Button>
              <Button size="xs" variant="secondary" compact onClick={() => setEditingMeta(false)}>
                {t('umedaCreation.cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <h2 className="text-18 font-semibold leading-snug text-[var(--text-primary)] [overflow-wrap:anywhere]">
              {work.title}
            </h2>
            {work.summary && (
              <p className="whitespace-pre-wrap text-13 leading-relaxed text-[var(--text-secondary)]">
                {work.summary}
              </p>
            )}
            {workTags.length > 0 && (
              <div className="flex flex-wrap gap-1.5 text-11 text-[var(--text-tertiary)]">
                {workTags.map((tag) => (
                  <span key={tag}>#{tag}</span>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* Lifecycle-Adaptive Order */}
      {publicationsFirst ? (
        <>
          {publicationsSection}
          {artifactsSection}
          {linksSection}
        </>
      ) : (
        <>
          {artifactsSection}
          {publicationsSection}
          {linksSection}
        </>
      )}

      <ConfirmDialog
        open={confirmAction !== null}
        onOpenChange={(open) => { if (!open && !confirmBusy) setConfirmAction(null); }}
        title={
          confirmAction?.kind === 'publication'
            ? t('umedaCreation.publication.deleteConfirmTitle')
            : t('umedaCreation.artifacts.deleteConfirmTitle')
        }
        description={
          confirmAction?.kind === 'publication'
            ? t('umedaCreation.publication.deleteConfirmDesc', { label: confirmAction.label })
            : t('umedaCreation.artifacts.deleteConfirmDesc', { label: confirmAction?.label ?? '' })
        }
        confirmText={t('umedaCreation.delete')}
        cancelText={t('umedaCreation.cancel')}
        confirmVariant="destructive"
        loading={confirmBusy}
        onConfirm={() => { void handleConfirmPendingAction(); }}
      />
    </div>
  );
}
