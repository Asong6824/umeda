import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Box, Network } from 'lucide-react';
import type { AgentKind, ProviderView } from '@cindy/model-providers';
import { Button } from '../ui/button';
import { SegmentedControl } from '../ui/segmented-control';
import { QuotaHoverCard } from '../status/QuotaHoverCard';
import { providerDisplayName } from '@/lib/providerDisplayName';
import { ProviderLogoMark, hasProviderLogo } from '../icons/ProviderLogoMark';
import { VendorIcon, agentKindToVendor } from '../sidebar/VendorIcon';
import { useProviderSubscriptionCard } from './useProviderSubscriptionCard';
import { useProviderAccountUsageCard } from './useProviderAccountUsageCard';
import { projectProviderConnections } from './providerConnectionsProjection';
import './provider-connections-overview.css';

const ENGINES = [
  { value: 'claude-code', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'pi', label: 'Pi' },
] as const;

interface Props {
  providers: readonly ProviderView[];
  onSelectProvider: (providerId: string) => void;
  onSelectModel: (providerId: string, modelId: string, agent: AgentKind) => void;
}

function ConnectionMark({ provider }: { provider: ProviderView }) {
  return hasProviderLogo(provider.id, provider.routing)
    ? <ProviderLogoMark providerId={provider.id} routing={provider.routing} size={18} />
    : <Box size={18} aria-hidden="true" />;
}

type ConnectionRow = ReturnType<typeof projectProviderConnections>[number];
interface Wire { id: string; providerId?: string; agent?: AgentKind; d: string }

/** Magpie routing/client.js drawWires/curve/fromSub, adapted to configuration
 * data and React. All bounds are read before committing SVG paths. See
 * docs/legal/magpie-ui-attribution.md for source attribution and MIT notice.
 * Gateway traces, polling and live-traffic animations are not ported. */
function ConnectionStage({ rows, agent, onAgentChange, onSelectProvider, onSelectModel }: {
  rows: ConnectionRow[]; agent: AgentKind; onAgentChange: (agent: AgentKind) => void;
} & Pick<Props, 'onSelectProvider' | 'onSelectModel'>) {
  const { t } = useTranslation();
  const stageRef = useRef<HTMLDivElement>(null);
  const [wires, setWires] = useState<Wire[]>([]);
  const [highlight, setHighlight] = useState<string | null>(null);
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let frame = 0;
    const draw = () => {
      frame = 0;
      const bounds = stage.getBoundingClientRect();
      if (!bounds.width) return;
      const boxes = new Map(Array.from(stage.querySelectorAll<HTMLElement>('[data-connection-node]'), node => {
        const r = node.getBoundingClientRect();
        return [node.dataset.connectionNode!, { l: r.left - bounds.left, r: r.right - bounds.left,
          t: r.top - bounds.top, b: r.bottom - bounds.top,
          cx: (r.left + r.right) / 2 - bounds.left, cy: (r.top + r.bottom) / 2 - bounds.top }] as const;
      }));
      const hub = boxes.get('hub');
      if (!hub) return;
      const curve = (a: NonNullable<typeof hub>, b: NonNullable<typeof hub>) => {
        const mx = (a.r + b.l) / 2;
        return `M${a.r} ${a.cy} C${mx} ${a.cy} ${mx} ${b.cy} ${b.l} ${b.cy}`;
      };
      const next: Wire[] = [];
      let originBottom = hub.b;
      for (const engine of ENGINES) {
        const source = boxes.get(`engine:${engine.value}`);
        if (source) {
          originBottom = Math.max(originBottom, source.b);
          next.push({ id: `engine:${engine.value}`, agent: engine.value, d: curve(source, hub) });
        }
      }
      for (const row of rows) {
        const head = boxes.get(`provider:${row.provider.id}`);
        if (!head) continue;
        // Narrow stage: a lane outside the provider/model text, as Magpie.
        const x = head.l - 16, y = originBottom + 16;
        next.push({ id: row.provider.id, providerId: row.provider.id, d: head.l > hub.r ? curve(hub, head)
          : `M${hub.cx} ${hub.b} L${hub.cx} ${y} C${hub.cx} ${y + 22} ${x} ${y + 2} ${x} ${y + 24} L${x} ${head.cy - 10} Q${x} ${head.cy} ${head.l} ${head.cy}` });
        const branchX = head.l + 12;
        for (const model of row.models.slice(0, 3)) {
          const leaf = boxes.get(`model:${row.provider.id}:${model.id}`);
          if (leaf) next.push({ id: `${row.provider.id}:${model.id}`, providerId: row.provider.id,
            d: `M${head.l} ${head.cy} Q${branchX} ${head.cy} ${branchX} ${head.cy + 12} L${branchX} ${leaf.cy - 10} Q${branchX} ${leaf.cy} ${leaf.l} ${leaf.cy}` });
        }
      }
      setWires(previous => previous.length === next.length && previous.every((wire, i) => wire.d === next[i].d && wire.id === next[i].id) ? previous : next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(draw); };
    draw();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    observer?.observe(stage);
    stage.querySelectorAll('[data-connection-node]').forEach(node => observer?.observe(node));
    return () => { observer?.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, [rows, agent]);
  return <div ref={stageRef} className="provider-routing-stage" data-testid="provider-routing-stage" aria-label={t('settings.providers.overview.connections')}>
    <svg className="provider-routing-wires" aria-hidden="true">
      {wires.map(wire => <path key={wire.id} d={wire.d} data-connection-branch={wire.providerId} className={wire.agent === agent || (highlight && highlight === wire.providerId) ? 'highlighted' : undefined} />)}
    </svg>
    <div className="provider-routing-origins">
      <div className="provider-routing-engines" role="radiogroup" aria-label={t('settings.providers.overview.engine')}>
        {ENGINES.map(engine => <Button key={engine.value} data-connection-node={`engine:${engine.value}`}
            data-settings-search-action="filter-configured-connections-by-engine" role="radio" aria-checked={engine.value === agent}
            tabIndex={engine.value === agent ? 0 : -1} variant="secondary" tone="quiet" size="sm" compact className="provider-routing-engine-control h-auto w-full min-w-0 p-0 text-[var(--text-primary)]"
            onClick={() => onAgentChange(engine.value)}
            onKeyDown={event => {
              const offset = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
              if (!offset) return;
              event.preventDefault();
              const index = (ENGINES.findIndex(item => item.value === engine.value) + offset + ENGINES.length) % ENGINES.length;
              onAgentChange(ENGINES[index].value);
              event.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[index]?.focus();
            }}>
          <span className="provider-routing-node w-full rounded-xl" data-selected={engine.value === agent}>
            <VendorIcon vendor={agentKindToVendor(engine.value)} size={26} colorClassName="text-[var(--text-primary)]" />
            <span className="flex min-h-7 items-center px-3 py-1 text-13">{engine.label}</span>
          </span>
        </Button>)}
      </div>
      <div className="provider-routing-node provider-routing-hub rounded-xl" data-connection-node="hub">
        <Network size={26} aria-hidden="true" />
        <span className="text-13 font-medium">Umeda</span>
        <span className="text-11 text-[var(--text-secondary)]">{t('settings.providers.overview.connections')}</span>
      </div>
    </div>
    <div className="provider-routing-branches">
      {rows.length === 0 && <p className="provider-routing-provider rounded-xl p-4 text-13 text-[var(--text-secondary)]">{t('settings.providers.overview.emptyEngine')}</p>}
      {rows.map(row => <div key={row.provider.id} className="provider-routing-branch"
        onMouseEnter={() => setHighlight(row.provider.id)} onMouseLeave={() => setHighlight(null)}
        onFocusCapture={() => setHighlight(row.provider.id)}
        onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHighlight(null); }}>
        <div className="provider-routing-provider rounded-xl">
          <div className="provider-routing-provider-head" data-connection-node={`provider:${row.provider.id}`}>
            <ConnectionMark provider={row.provider} />
            <Button data-settings-search-action="open-provider-detail-from-connections" variant="secondary" tone="quiet" size="sm"
              compact className="provider-routing-name text-[var(--text-primary)]" onClick={() => onSelectProvider(row.provider.id)}>
              {providerDisplayName(row.provider, t)}<ArrowRight size={12} className="shrink-0" aria-hidden="true" />
            </Button>
            {(row.disabled || !row.provider.connected) && <span className="text-11 text-[var(--text-secondary)]">
              {t(`settings.providers.overview.${row.disabled ? 'suspended' : 'disconnected'}`)}
            </span>}
          </div>
          <p className="provider-routing-endpoint text-12 text-[var(--text-secondary)]">{row.origin ?? t('settings.providers.overview.unknownRoute')}</p>
          <p className="provider-routing-count text-11 text-[var(--text-secondary)]">{t('settings.providers.overview.modelCount', { count: row.models.length })}</p>
        </div>
        <div className="provider-routing-models">
          {row.models.slice(0, 3).map(model => <div key={model.id} className="provider-routing-model rounded-xl">
            <Button data-connection-node={`model:${row.provider.id}:${model.id}`} data-settings-search-action="open-exact-provider-model-detail"
              variant="secondary" tone="quiet" size="sm" compact className="provider-routing-name text-[var(--text-primary)]"
              onClick={() => onSelectModel(row.provider.id, model.id, agent)}>{model.name}</Button>
            {(model.origin !== row.origin || model.protocol || model.disabled) && <p className="px-3 text-11 text-[var(--text-secondary)]">
              {model.origin !== row.origin ? `${model.origin ?? t('settings.providers.overview.unknownRoute')}${model.protocol ? ` · ${model.protocol}` : ''}` : model.protocol}
              {model.disabled ? ` · ${t('settings.providers.overview.modelUnavailable')}` : ''}
            </p>}
          </div>)}
          {row.models.length > 3 && <Button data-settings-search-action="open-provider-full-model-list" variant="secondary" tone="quiet" size="sm"
            compact className="provider-routing-more" onClick={() => onSelectProvider(row.provider.id)}>{t('settings.providers.overview.allModels')}<ArrowRight size={12} aria-hidden="true" /></Button>}
        </div>
      </div>)}
    </div>
  </div>;
}

function QuotaContent({ provider }: { provider: ProviderView }) {
  const { t } = useTranslation();
  const subscription = useProviderSubscriptionCard(provider);
  const api = useProviderAccountUsageCard(provider);
  const account = subscription ?? api.account;
  return account ? <QuotaHoverCard variant="embedded" account={account} /> : (
    <p className="px-4 py-3 text-13 text-[var(--text-secondary)]">
      {t('settings.providers.overview.noUsage')}
    </p>
  );
}

/** Only observe rows that have reached the viewport; unmounting the quota view stops reads. */
function QuotaRow({ provider, onSelect }: { provider: ProviderView; onSelect: () => void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} className="provider-routing-quota rounded-xl">
      <div className="flex flex-wrap items-center gap-2 px-4">
        <ConnectionMark provider={provider} />
        <Button data-settings-search-action="open-provider-detail-from-usage" variant="secondary" tone="quiet" size="sm" onClick={onSelect} className="h-auto min-h-7 min-w-0 max-w-full whitespace-normal py-1">
          <span className="min-w-0 break-words">{providerDisplayName(provider, t)}</span>
          <ArrowRight size={14} className="shrink-0" aria-hidden="true" />
        </Button>
        {(provider.suspended || !provider.connected) && <span className="text-12 text-[var(--text-secondary)]">
          {t(`settings.providers.overview.${provider.suspended ? 'suspended' : 'disconnected'}`)}
        </span>}
      </div>
      {provider.suspended || !provider.connected ? (
        <p className="px-4 py-3 text-13 text-[var(--text-secondary)]">{t('settings.providers.overview.openToCheck')}</p>
      ) : visible ? <QuotaContent provider={provider} /> : (
        <p className="px-4 py-3 text-13 text-[var(--text-secondary)]">{t('settings.providers.overview.noUsage')}</p>
      )}
    </div>
  );
}

export function ProviderConnectionsOverview({ providers, onSelectProvider, onSelectModel }: Props) {
  const { t } = useTranslation();
  const [view, setView] = useState<'connections' | 'usage'>('connections');
  const [agent, setAgent] = useState<AgentKind>('claude-code');
  const rows = useMemo(() => projectProviderConnections(providers, agent), [providers, agent]);
  return (
    <section data-testid="provider-connections-overview" className="provider-connections-overview min-h-0 flex-1 overflow-y-auto p-4">
      <div className="provider-routing-toolbar">
        <h2 className="text-16 font-medium text-[var(--text-primary)]">{t('settings.providers.overview.title')}</h2>
        <SegmentedControl data-settings-search-action="switch-overview-read-only-view"
          value={view} onValueChange={setView} role="tablist" aria-label={t('settings.providers.overview.title')}
          options={[
            { value: 'connections', label: t('settings.providers.overview.connections'), id: 'provider-overview-connections-tab', 'aria-controls': 'provider-overview-connections' },
            { value: 'usage', label: t('settings.providers.overview.usage'), id: 'provider-overview-usage-tab', 'aria-controls': 'provider-overview-usage' },
          ]}
        />
      </div>
      <p className="mt-2 text-12 leading-relaxed text-[var(--text-secondary)]">{t('settings.providers.overview.scope')}</p>
      {view === 'connections' ? (
        <div id="provider-overview-connections" role="tabpanel" aria-labelledby="provider-overview-connections-tab" className="mt-4">
          <p className="provider-routing-caption text-12 leading-relaxed text-[var(--text-secondary)]">{t('settings.providers.overview.configuredOnly')}</p>
          <ConnectionStage rows={rows} agent={agent} onAgentChange={setAgent} onSelectProvider={onSelectProvider} onSelectModel={onSelectModel} />
        </div>
      ) : (
        <div id="provider-overview-usage" role="tabpanel" aria-labelledby="provider-overview-usage-tab" className="mt-4">
          <p className="text-12 leading-relaxed text-[var(--text-secondary)]">{t('settings.providers.overview.usageNote')}</p>
          {providers.length === 0 ? <p className="py-8 text-13 text-[var(--text-secondary)]">{t('settings.providers.overview.empty')}</p> : (
            <div className="provider-routing-quota-grid">{providers.map(provider => (
              <QuotaRow key={provider.id} provider={provider} onSelect={() => onSelectProvider(provider.id)} />
            ))}</div>
          )}
        </div>
      )}
    </section>
  );
}
