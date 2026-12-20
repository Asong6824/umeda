import { useEffect, useMemo, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  CREATION_PLATFORM_PRESETS,
  formatCompactMetric,
  platformDisplayLabel,
  type CreationKind,
  type CreationMetricComparisonRow,
  type CreationOverviewStats,
} from '@cindy/maker-shared/creation-studio';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { requestCreation } from './client';

interface CreationAnalyticsViewProps {
  stats: CreationOverviewStats | null;
  kindFilter: CreationKind | 'all';
  version: number;
  onSelectWork: (workId: string) => void;
}

type WindowChoice = 'latest' | '24h' | '72h' | '7d';
type SortKey = 'views' | 'completion' | 'engagement' | 'followers';

export function CreationAnalyticsView({
  stats,
  kindFilter,
  version,
  onSelectWork,
}: CreationAnalyticsViewProps) {
  const { t, i18n } = useTranslation();
  const [platform, setPlatform] = useState<string>('all');
  const [windowChoice, setWindowChoice] = useState<WindowChoice>('latest');
  const [sortBy, setSortBy] = useState<SortKey>('views');
  const [rows, setRows] = useState<CreationMetricComparisonRow[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const targetHours = windowChoice === '24h' ? 24 : windowChoice === '72h' ? 72 : windowChoice === '7d' ? 168 : undefined;
    void requestCreation({
      operation: 'query_metrics',
      mode: targetHours ? 'window' : 'latest',
      ...(targetHours ? { target_hours: targetHours } : {}),
      ...(platform !== 'all' ? { platform } : {}),
      ...(kindFilter !== 'all' ? { kind: kindFilter } : {}),
      limit: 120,
    }).then((res) => {
      if (alive) {
        setRows(res.comparisons ?? []);
        setLoading(false);
      }
    }).catch(() => {
      if (alive) setLoading(false);
    });
    return () => { alive = false; };
  }, [platform, windowChoice, kindFilter, version]);

  const sortedRows = useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) => {
      if (sortBy === 'completion') return (b.snapshot.completion_rate ?? -1) - (a.snapshot.completion_rate ?? -1);
      if (sortBy === 'engagement') return (b.engagement_rate ?? -1) - (a.engagement_rate ?? -1);
      if (sortBy === 'followers') return (b.snapshot.new_followers ?? -1) - (a.snapshot.new_followers ?? -1);
      return (b.snapshot.views ?? -1) - (a.snapshot.views ?? -1);
    });
    return copy;
  }, [rows, sortBy]);

  const maxViews = useMemo(
    () => Math.max(1, ...sortedRows.map((r) => r.snapshot.views ?? 0)),
    [sortedRows],
  );

  return (
    <div className="flex flex-col gap-5 px-7 pb-8 pt-5">
      {/* KPI Strip */}
      {stats && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] px-4 py-3">
            <div className="text-11 text-[var(--text-tertiary)]">{t('umedaCreation.stats.totalWorks')}</div>
            <div className="mt-1 text-20 font-semibold text-[var(--text-primary)]">{stats.total_works}</div>
          </div>
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] px-4 py-3">
            <div className="text-11 text-[var(--text-tertiary)]">{t('umedaCreation.stats.published')}</div>
            <div className="mt-1 text-20 font-semibold text-[var(--text-primary)]">{stats.published_publications}</div>
          </div>
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] px-4 py-3">
            <div className="text-11 text-[var(--text-tertiary)]">{t('umedaCreation.stats.totalViews')}</div>
            <div className="mt-1 text-20 font-semibold text-[var(--text-primary)]">{formatCompactMetric(stats.total_views)}</div>
          </div>
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] px-4 py-3">
            <div className="text-11 text-[var(--text-tertiary)]">{t('umedaCreation.stats.avgCompletion')}</div>
            <div className="mt-1 text-20 font-semibold text-[var(--text-primary)]">
              {stats.avg_completion_rate !== null ? `${stats.avg_completion_rate}%` : '—'}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] px-4 py-3">
            <div className="text-11 text-[var(--text-tertiary)]">{t('umedaCreation.stats.newFollowers')}</div>
            <div className="mt-1 text-20 font-semibold text-[var(--text-primary)]">{formatCompactMetric(stats.total_new_followers)}</div>
          </div>
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={t('umedaCreation.publication.platform')}
            value={platform}
            onChange={(e) => setPlatform(e.target.value)}
            className="h-8 rounded-full border border-[var(--border-default)] bg-[var(--surface-elevated)] px-3 text-12 text-[var(--text-primary)]"
          >
            <option value="all">{t('umedaCreation.analytics.allPlatforms')}</option>
            {CREATION_PLATFORM_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>{platformDisplayLabel(p.id, i18n.language)}</option>
            ))}
          </select>

          <SegmentedControl
            aria-label={t('umedaCreation.analytics.windowLatest')}
            value={windowChoice}
            onValueChange={(v) => setWindowChoice(v as WindowChoice)}
            options={[
              { value: 'latest', label: t('umedaCreation.analytics.windowLatest') },
              { value: '24h', label: '24h' },
              { value: '72h', label: '72h' },
              { value: '7d', label: '7d' },
            ]}
          />
        </div>

        <SegmentedControl
          aria-label={t('umedaCreation.metrics.views')}
          value={sortBy}
          onValueChange={(v) => setSortBy(v as SortKey)}
          options={[
            { value: 'views', label: t('umedaCreation.metrics.views') },
            { value: 'completion', label: t('umedaCreation.metrics.completion') },
            { value: 'engagement', label: t('umedaCreation.analytics.engagement') },
            { value: 'followers', label: t('umedaCreation.metrics.newFollowers') },
          ]}
        />
      </div>

      {/* Comparison Table */}
      {loading ? (
        <div className="flex justify-center py-12"><Spinner /></div>
      ) : sortedRows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-default)] px-6 py-14 text-center">
          <p className="text-15 font-medium text-[var(--text-primary)]">{t('umedaCreation.analytics.empty')}</p>
          <p className="mt-1.5 text-13 text-[var(--text-secondary)]">{t('umedaCreation.analytics.emptyHint')}</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)]">
          <table className="w-full text-left text-13">
            <thead>
              <tr className="border-b border-[var(--border-default)] text-11 text-[var(--text-tertiary)]">
                <th className="px-4 py-2.5 font-medium">{t('umedaCreation.analytics.work')}</th>
                <th className="px-3 py-2.5 font-medium">{t('umedaCreation.publication.platform')}</th>
                <th className="px-3 py-2.5 font-medium">{t('umedaCreation.metrics.views')}</th>
                <th className="px-3 py-2.5 font-medium">{t('umedaCreation.metrics.completion')}</th>
                <th className="px-3 py-2.5 font-medium">{t('umedaCreation.analytics.engagement')}</th>
                <th className="px-3 py-2.5 font-medium">{t('umedaCreation.metrics.likes')}</th>
                <th className="px-3 py-2.5 font-medium">{t('umedaCreation.metrics.favorites')}</th>
                <th className="px-3 py-2.5 font-medium">{t('umedaCreation.metrics.newFollowers')}</th>
                <th className="px-3 py-2.5 font-medium">{t('umedaCreation.metrics.capturedAt')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-default)]">
              {sortedRows.map((row) => {
                const ratio = Math.max(2, Math.round(((row.snapshot.views ?? 0) / maxViews) * 100));
                return (
                  <tr
                    key={`${row.publication_id}-${row.snapshot.id}`}
                    className="cursor-pointer transition-colors hover:bg-[var(--surface-hover-soft)]"
                    onClick={() => onSelectWork(row.work_id)}
                  >
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-[var(--text-primary)]">{row.platform_title}</div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-11 text-[var(--text-tertiary)]">
                        {row.series_title && <span>{row.series_title}</span>}
                        {row.slug && <span>{row.slug}</span>}
                        {row.platform_url && (
                          <a
                            href={row.platform_url}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center text-[var(--accent-emphasis)] hover:underline"
                          >
                            <ExternalLink size={10} aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-11 text-[var(--text-secondary)]">
                        {platformDisplayLabel(row.platform, i18n.language)}
                      </span>
                    </td>
                    <td className="min-w-[140px] px-3 py-2.5">
                      <div className="font-semibold text-[var(--text-primary)]">{formatCompactMetric(row.snapshot.views)}</div>
                      <div className="mt-1 h-1.5 w-24 overflow-hidden rounded-full bg-[var(--surface-chip)]">
                        <div className="h-full rounded-full bg-[var(--accent-emphasis)]" style={{ width: `${ratio}%` }} />
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-[var(--text-primary)]">
                      {row.snapshot.completion_rate !== null ? `${row.snapshot.completion_rate}%` : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-[var(--text-primary)]">
                      {row.engagement_rate !== null ? `${row.engagement_rate}%` : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-[var(--text-secondary)]">{formatCompactMetric(row.snapshot.likes)}</td>
                    <td className="px-3 py-2.5 text-[var(--text-secondary)]">{formatCompactMetric(row.snapshot.favorites)}</td>
                    <td className="px-3 py-2.5 text-[var(--text-secondary)]">{formatCompactMetric(row.snapshot.new_followers)}</td>
                    <td className="px-3 py-2.5 text-11 whitespace-nowrap text-[var(--text-tertiary)]">
                      {row.snapshot.hours_since_publish !== null
                        ? `+${row.snapshot.hours_since_publish}h`
                        : new Date(row.snapshot.captured_at).toLocaleDateString()}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
