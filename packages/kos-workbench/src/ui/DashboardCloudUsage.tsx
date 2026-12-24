import { useMemo, useState } from 'react';
import type { VaultUsage } from '@umeda/device-link';
import type { LibraryModel } from '../library/model';
import { dashboardCopy, dashboardDateLocale } from '../dashboard/copy';
import { DashboardCloudPurge } from './DashboardCloudPurge';
import { Icon } from './Icons';
import { formatBytes } from './formatBytes';

/**
 * Cloud footprint of the selected vault, drawn as a tick dial: one tick is one percent
 * of the stored bytes, twelve o'clock is zero and the dial reads clockwise. The centre
 * carries the total, so the card answers "how much is in the cloud" before it answers
 * "what is it made of". Exact bytes and shares live in the legend beside the dial: a
 * segment below one percent stays readable there even when it earns no tick, and the
 * dial itself stays free of labels that a narrow card would clip.
 * Byte counts use the app-wide `formatBytes` wording (B / KB / MB / GB), so the same
 * number reads identically here and in the settings storage section.
 */
const TICKS = 100;
const CX = 160, CY = 142, R0 = 84;
const rad = (deg: number) => (deg * Math.PI) / 180;
const polar = (radius: number, deg: number): [number, number] => [CX + radius * Math.cos(rad(deg)), CY + radius * Math.sin(rad(deg))];
/** Deterministic jitter: the same usage always draws the same dial. */
const jitter = (index: number, salt: number) => {
  const value = Math.sin((index + 1) * 12.9898 + salt * 78.233) * 43758.5453;
  return value - Math.floor(value);
};

function share(value: number, total: number, locale: string): string {
  if (!total || value <= 0) return '0%';
  const percent = (value / total) * 100;
  const number = new Intl.NumberFormat(dashboardDateLocale(locale), { maximumFractionDigits: percent < 1 ? 2 : 1 });
  return `${number.format(percent)}%`;
}

export function DashboardCloudUsage({ store, vaultId, usage, loading, failed, locale, compact = false, onRefresh }: {
  store: LibraryModel;
  vaultId: string;
  usage: VaultUsage | null | undefined;
  loading: boolean;
  failed: boolean;
  locale: string;
  compact?: boolean;
  onRefresh(): void;
}) {
  const copy = dashboardCopy(locale);
  const number = new Intl.NumberFormat(dashboardDateLocale(locale));
  const [purging, setPurging] = useState(false);
  /** Null when the scan is partial or nothing is stored: the card then shows the note instead of a dial. */
  const ticks = useMemo(() => {
    if (!usage || !usage.complete || !usage.blobBytes) return null;
    const liveTicks = Math.round((Math.min(usage.liveObjectBytes, usage.blobBytes) / usage.blobBytes) * TICKS);
    return Array.from({ length: TICKS }, (_, index) => {
      const angle = index * 3.6 - 90;
      const [x1, y1] = polar(R0, angle), [x2, y2] = polar(R0 + 9 + jitter(index, 1) * 6, angle);
      return { index, angle, x1, y1, x2, y2, segment: index < liveTicks ? 'live' : 'retained' };
    });
  }, [usage]);
  if (failed) return <>
    <p className="dashboard-empty" role="alert">{copy.failed}</p>
    <div className="dashboard-card-actions"><button onClick={onRefresh}><Icon name="refresh" />{copy.refresh}</button></div>
  </>;
  if (loading || usage === undefined) return <p className="dashboard-empty">{copy.loading}</p>;
  if (usage === null) return <p className="dashboard-empty">{copy.cloudUnsupported}</p>;
  const retained = usage.complete ? Math.max(0, usage.blobBytes - Math.min(usage.liveObjectBytes, usage.blobBytes)) : null;
  const describe = [
    `${copy.cloudTotal}: ${formatBytes(usage.blobBytes)}`,
    `${copy.cloudLive}: ${formatBytes(usage.liveObjectBytes)} · ${number.format(usage.liveFiles)}`,
    ...(retained === null ? [] : [`${copy.cloudRetained}: ${formatBytes(retained)}`]),
  ].join('; ');
  return <>
    <div className="dashboard-cloud-main">
    {ticks ? <svg className="dashboard-cloud-dial" viewBox="56 38 208 208" role="img" aria-label={describe}>
      {ticks.map(tick => <line key={tick.index} className={`dashboard-cloud-tick ${tick.segment}`} x1={tick.x1} y1={tick.y1} x2={tick.x2} y2={tick.y2}
        style={{ animationDelay: `${tick.index * 6}ms` }} />)}
      {ticks.filter(tick => tick.index % 10 === 0).map(tick => {
        const [dx, dy] = polar(R0 - 5, tick.angle);
        return <circle key={tick.index} className="dashboard-cloud-dot" cx={dx} cy={dy} r={0.9} />;
      })}
      <text className="dashboard-cloud-total" x={CX} y={CY} textAnchor="middle">{formatBytes(usage.blobBytes)}</text>
      <text className="dashboard-cloud-caption" x={CX} y={CY + 18} textAnchor="middle">{copy.cloudTotal}</text>
    </svg> : <p className="dashboard-note">{copy.cloudPartial}</p>}
    <ul className="dashboard-cloud-legend">
      {/* Without a finished scan there is no dial to carry the total, so the lower bound is shown here. */}
      {!usage.complete && <li className="dashboard-subpanel"><span>{copy.cloudTotal}</span>
        <strong>{formatBytes(usage.blobBytes)}</strong></li>}
      <li className="dashboard-subpanel"><i className="dashboard-cloud-key live" aria-hidden="true" /><span>{copy.cloudLive}</span>
        <strong>{formatBytes(usage.liveObjectBytes)}</strong>
        {usage.complete && <small>{share(usage.liveObjectBytes, usage.blobBytes, locale)}</small>}</li>
      {retained !== null && (retained > 0 || usage.tombstones > 0) && <li className="dashboard-subpanel"><i className="dashboard-cloud-key retained" aria-hidden="true" /><span>{compact ? copy.cloudRetainedCompact : copy.cloudRetained}</span>
        <strong>{formatBytes(retained)}</strong>
        <small>{compact ? share(retained, usage.blobBytes, locale) : `${share(retained, usage.blobBytes, locale)} · ${number.format(usage.tombstones)} ${copy.cloudDeleted}`}</small></li>}
      <li className="dashboard-cloud-files"><span>{copy.cloudFiles}</span>
        <strong>{number.format(usage.liveFiles)} / {number.format(usage.fileLimit)}</strong></li>
    </ul>
    </div>
    <div className="dashboard-cloud-footer">
      <p className="dashboard-note">{copy.cloudHint}</p>
      <div className="dashboard-card-actions">
        <button onClick={onRefresh}><Icon name="refresh" />{copy.refresh}</button>
        {/* Manual only: the dialog previews the exact outcome before anything is removed. */}
        <button className="dashboard-btn-primary" onClick={() => setPurging(true)}>{copy.purgeAction}</button>
      </div>
    </div>
    {purging && <DashboardCloudPurge store={store} vaultId={vaultId} locale={locale} onReleased={onRefresh} onClose={() => setPurging(false)} />}
  </>;
}
