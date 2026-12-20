/**
 * Logic of a quota panel, shared by every platform's presentation.
 *
 * The overview (`service.ts`) collects quota and usage; this controller turns it into the
 * complete panel view (task activity, remote-control indicator), raises the low-quota
 * notification and carries out what the user does in the panel. A presentation only draws
 * the view it is given and reports the user's commands: the macOS menu bar helper today
 * (`menubar/service.ts`), a tray panel on another platform later.
 */

import { app, Notification } from 'electron';
import { APP_DISPLAY_NAME } from '@umeda/maker-shared/branding';
import type { WorkItemSummary } from '@umeda/maker-shared/work-management';
import type { WorkSyncStatus } from '@umeda/maker-shared/work-replication';

import type {
  MenubarGate,
  MenubarHelperMessage,
  MenubarSettings,
  MenubarSettingsPatch,
  MenubarView,
} from '../../shared/menubarQuota.js';
import { getAgentIslandService } from '../agent-island/service.js';
import { getActiveAppSession, isAppSessionBoundaryPending, onAppSessionInvalidated } from '../appSessionState.js';
import { onAuthStateChange } from '../authManager.js';
import * as deepLink from '../deepLink.js';
import { getActiveControllers } from '../device-link/dispatch.js';
import * as deviceLink from '../device-link/index.js';
const getReceivedShares = (..._a: unknown[]): any[] => [];
const onProviderShareReceivedChanged = (..._a: unknown[]) => () => {};
const providerShareAccessEpoch = (): number => 0;
const readReceivedProviderShareQuota = async (..._a: unknown[]): Promise<any> => null;
import { activeSelfHostedRelay } from '../device-link/selfHostedRelayRouting.js';
import { onDeviceLinkSettingChanged, readDeviceLinkSettings } from '../device-link/settings-store.js';
import { getResolvedMainLocale, mainStringKeysUnder, rawMainString } from '../i18n.js';
import { tryGetDbClient } from '../localDb/client/current.js';
import { createLogger } from '../logger.js';
import { inspectAppDefaultModel } from '../maker-ipc/appDefaultModelControl.js';
import { applyNewMakerDraftRoute } from '../maker-ipc/register.js';
import { getDesktopNotificationsEnabled } from '../notificationService.js';
import { emptyMenubarInputs } from '../menubar/collect.js';
import { MENUBAR_HARNESS_LOGOS } from '../menubar/logos.js';
import { buildMenubarActivities } from '../menubar/activity.js';
import { buildMenubarView, isLowOnEverything, type MenubarBuildInput, type MenubarSubscriptionInput } from '../menubar/snapshot.js';
import { buildMenubarUiStrings, createMenubarTranslate } from '../menubar/strings.js';
import { buildUmedaSentinel } from '../menubar/umedaSentinel.js';
import { currentLedgerCurrency } from '../usage/ledgerCurrency.js';
import { getVaultSyncHealthSnapshot, subscribeVaultSyncHealth } from '../vault-sync/runtime.js';
import { executeWorkManagementRequest, isWorkManagementAvailable, subscribeWorkManagementChanges } from '../work-management/service.js';
import { getQuotaOverviewService, type QuotaOverviewBuild, type QuotaOverviewService } from './service.js';

import { SharedQuotaReader } from '../menubar/sharedSubscriptions.js';

const IS_UMEDA_CLIENT = APP_DISPLAY_NAME === 'Umeda';
const UMEDA_WORK_LIST_MAX_PAGES = 4;

const log = createLogger('quota-panel');

/** What the user does in a panel; the macOS helper sends these as messages. */
export type QuotaPanelCommand = Exclude<MenubarHelperMessage, { type: 'ready' } | { type: 'error' }>;

/** A platform's way of showing the panel. */
export interface QuotaPanelPresenter {
  /** Draws the complete view; called on every change. */
  publish(view: MenubarView): void;
  /** Brings the panel up, for the low-quota notification. */
  open(): void;
}

export interface QuotaPanelDeps {
  /** Opens a new task in the main window (the app menu's "New Task" command). */
  openNewTask(): void;
  /** Settings written from the panel; a presentation stops when it is switched off. */
  onSettingsChanged?(settings: MenubarSettings): void;
  /** Defaults to the app-wide overview. */
  overview?: QuotaOverviewService;
}

const running = new Set<QuotaPanelController>();

/** Remote-control activity changed; every running panel updates its indicator. */
export function refreshQuotaPanelsControlState(): void {
  for (const panel of running) panel.refreshControlState();
}

export class QuotaPanelController {
  private readonly overview: QuotaOverviewService;
  private started = false;
  private panelOpen = false;
  private sharedSources: MenubarSubscriptionInput[] = [];
  private sharedScope: string | null = null;
  private sharedReader: SharedQuotaReader | null = null;
  private lastView: MenubarView | null = null;
  /** Null until the first build, so launching while low does not notify. */
  private wasLow: boolean | null = null;
  private lowNotification: Notification | null = null;
  private disposers: (() => void)[] = [];
  private workItems: WorkItemSummary[] = [];
  private workSyncStatus: WorkSyncStatus | null = null;
  private workOwnerId: string | null = null;
  private workSessionGeneration: number | null = null;
  private workReadSeq = 0;
  private keepAwakeOverride: boolean | null = null;

  constructor(private readonly presenter: QuotaPanelPresenter, private readonly deps: QuotaPanelDeps) {
    this.overview = deps.overview ?? getQuotaOverviewService();
  }

  get settings(): MenubarSettings {
    return this.overview.settings;
  }

  updateSettings(patch: MenubarSettingsPatch): MenubarSettings {
    const settings = this.overview.updateSettings(patch);
    this.deps.onSettingsChanged?.(settings);
    return settings;
  }

  /** The view last handed to the presentation. */
  get view(): MenubarView | null {
    return this.lastView;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.wasLow = null;
    running.add(this);
    this.disposers.push(this.overview.subscribe((build) => this.publish(build)));
    const island = getAgentIslandService();
    if (island) this.disposers.push(island.subscribeTaskOverview(() => this.publishTaskOverview()));
    if (IS_UMEDA_CLIENT) {
      const clearWorkCache = () => {
        this.workReadSeq += 1;
        this.workItems = [];
        this.workSyncStatus = null;
        this.workOwnerId = null;
        this.workSessionGeneration = null;
        this.refreshUmedaState();
      };
      this.disposers.push(onAppSessionInvalidated(() => { clearWorkCache(); }));
      this.disposers.push(onAuthStateChange(() => {
        clearWorkCache();
        void this.refreshUmedaWorkState();
      }));
      this.disposers.push(onDeviceLinkSettingChanged((key) => {
        if (key === 'keepAwake') this.refreshUmedaState();
      }));
      this.disposers.push(subscribeVaultSyncHealth(() => this.refreshUmedaState()));
      this.disposers.push(subscribeWorkManagementChanges(() => { void this.refreshUmedaWorkState(); }));
      void this.refreshUmedaWorkState();
    }
    // Subscribed first, so the first build after acquiring reaches the presentation.
    this.disposers.push(this.overview.acquire());
    const current = this.overview.latest();
    if (current) this.publish(current);
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    running.delete(this);
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose();
      } catch {
        // Listener already gone.
      }
    }
    this.panelOpen = false;
    this.sharedReader?.setOpen(false);
    this.overview.setInteractive(false);
    this.lastView = null;
    this.workReadSeq += 1;
    this.workItems = [];
    this.workSyncStatus = null;
    this.workOwnerId = null;
    this.workSessionGeneration = null;
    this.keepAwakeOverride = null;
    this.lowNotification?.close();
    this.lowNotification = null;
  }

  /** Remote activity updates the indicator immediately, independently of usage collection. */
  refreshControlState(): void {
    if (!this.started || !this.lastView || this.lastView.gate) return;
    const control = controlState();
    if (
      this.lastView.remotelyControlled === control.remotelyControlled
      && JSON.stringify(this.lastView.remoteControllerNames) === JSON.stringify(control.remoteControllerNames)
    ) return;
    this.show({ ...this.lastView, ...control });
  }

  handle(command: QuotaPanelCommand): void {
    switch (command.type) {
      case 'panel':
        if (this.started) {
          this.panelOpen = command.open;
          this.overview.setInteractive(command.open);
          this.setSharedOpen();
          if (IS_UMEDA_CLIENT && command.open) void this.refreshUmedaWorkState();
        }
        return;
      case 'refresh':
        this.overview.refresh(true);
        this.sharedReader?.refresh();
        if (IS_UMEDA_CLIENT) void this.refreshUmedaWorkState();
        return;
      case 'open-app':
        showMainWindow();
        return;
      case 'open-new-task':
        showMainWindow();
        this.deps.openNewTask();
        return;
      case 'open-umeda-page':
        deepLink.openMainWindowUmedaPage?.(command.page, command.itemId);
        return;
      case 'toggle-keep-awake':
        this.toggleKeepAwake(command.enabled);
        return;
      case 'open-session':
        if (this.lastView?.activities?.some(row => row.sessionId === command.sessionId)) {
          getAgentIslandService()?.openTaskOverviewSession(command.sessionId);
        } else {
          deepLink.openMainWindowSession(command.sessionId);
        }
        return;
      case 'detail-action':
        void this.runDetailAction(command.sourceId);
        return;
      case 'open-provider-settings':
        deepLink.openMainWindowVoiceSettings('providers');
        return;
      case 'open-remote-control-settings':
        deepLink.openMainWindowRemoteControlSettings();
        return;
      case 'settings':
        this.updateSettings(command.patch);
        return;
    }
  }

  private show(view: MenubarView): void {
    this.lastView = view;
    this.presenter.publish(view);
  }

  private publish(build: QuotaOverviewBuild): void {
    const gate = build.view.gate ?? undefined;
    // Received quotas belong only to this visible panel, never the overview/widget cache.
    const owner = getActiveAppSession();
    const sources = this.panelOpen && !gate && !isAppSessionBoundaryPending()
      && this.sharedScope === `${owner.dataOwnerId}:${owner.generation}` ? this.sharedSources.map(source => ({
      ...source, plan: build.input.t(source.shared?.highestWeekly ? 'shared.highestWeekly' : 'shared.label'),
      shared: { ...source.shared, label: source.shared?.label ?? source.brand,
        note: build.input.t(source.shared?.highestWeekly ? 'shared.highestWeeklyNote' : 'shared.note') },
    })) : [];
    const view = sources.length ? buildMenubarView({ ...build.input, nowMs: Date.now(), sources: [...build.input.sources, ...sources] }) : build.view;
    this.show({ ...view, ...this.taskOverview(gate), ...controlState(gate), ...this.umedaProjection(view, gate) });
    if (gate) {
      // The first real build after signing in counts as a first build again.
      this.wasLow = null;
      return;
    }
    this.updateLowAlert(isLowOnEverything(build.input), build.input);
  }

  private setSharedOpen(): void {
    if (!this.panelOpen) { this.sharedReader?.setOpen(false); return; }
    this.sharedReader ??= new SharedQuotaReader({
      scope: () => {
        const scope = getActiveAppSession();
        return isAppSessionBoundaryPending() || !scope.dataOwnerId ? null : `${scope.dataOwnerId}:${scope.generation}`;
      },
      shares: getReceivedShares,
      accessEpoch: providerShareAccessEpoch,
      read: readReceivedProviderShareQuota,
      subscribe: changed => {
        const offShares = onProviderShareReceivedChanged(changed);
        const offAuth = onAuthStateChange(changed);
        const offSession = onAppSessionInvalidated(changed);
        return () => { offShares(); offAuth(); offSession(); };
      },
      publish: sources => {
        this.sharedSources = sources;
        const owner = getActiveAppSession();
        this.sharedScope = `${owner.dataOwnerId}:${owner.generation}`;
        const build = this.overview.latest();
        if (this.started) {
          if (build) this.publish(build);
          else this.publishUnavailableOverview();
        }
      },
    });
    this.sharedReader.setOpen(this.started && this.panelOpen);
  }

  /** Identity invalidation cannot wait for an overview still collecting the old owner's data. */
  private publishUnavailableOverview(): void {
    const nowMs = Date.now();
    const locale = getResolvedMainLocale();
    const raw = (key: string) => rawMainString(key, locale);
    const view = buildMenubarView({
      ...emptyMenubarInputs(nowMs, ''), nowMs, locale,
      moneySymbol: currentLedgerCurrency() === 'CNY' ? '¥' : '$', settings: this.settings,
      harnessLogos: MENUBAR_HARNESS_LOGOS,
      uiStrings: buildMenubarUiStrings(mainStringKeysUnder('menubar.ui'), raw, locale),
      t: createMenubarTranslate(locale, raw),
      ...(!getActiveAppSession().dataOwnerId ? { gate: 'sign-in' as const } : {}),
    });
    this.wasLow = null;
    this.show({ ...view, ...this.taskOverview('sign-in'), ...controlState('sign-in'), ...this.umedaProjection(view, 'sign-in') });
  }

  private umedaProjection(view: MenubarView, gate?: MenubarGate): Pick<MenubarView, 'umeda'> {
    if (!IS_UMEDA_CLIENT) return {};
    const locale = getResolvedMainLocale();
    const t = createMenubarTranslate(locale, (key) => rawMainString(key, locale));
    const session = getActiveAppSession();
    const sessionReady = !gate && !isAppSessionBoundaryPending() && !!session.dataOwnerId;
    const personalRelay = activeSelfHostedRelay()?.authMode === 'none';
    const workAvailable = sessionReady && personalRelay && isWorkAvailableSafely();
    const kosAvailable = sessionReady && personalRelay;
    const workMatchesSession =
      workAvailable
      && this.workOwnerId === session.dataOwnerId
      && this.workSessionGeneration === session.generation;
    return {
      umeda: buildUmedaSentinel({
        keepAwake: this.keepAwakeOverride ?? readKeepAwakeSafely(),
        moneySymbol: view.moneySymbol,
        tasks: view.tasks,
        usage: view.usage,
        scope: view.settings.scope,
        privacy: view.settings.privacy,
        workAvailable,
        kosAvailable,
        workItems: workMatchesSession ? this.workItems : [],
        workSync: workMatchesSession ? this.workSyncStatus : null,
        vaultSync: kosAvailable ? getVaultSyncHealthSnapshot() : null,
        t,
      }),
    };
  }

  private refreshUmedaState(): void {
    if (!IS_UMEDA_CLIENT || !this.started || !this.lastView) return;
    const next = this.umedaProjection(this.lastView, this.lastView.gate);
    if (JSON.stringify(this.lastView.umeda) === JSON.stringify(next.umeda)) return;
    this.show({ ...this.lastView, ...next });
  }

  private toggleKeepAwake(enabled: boolean): void {
    this.keepAwakeOverride = enabled;
    this.refreshUmedaState();
    const setter = deviceLink.setKeepAwakeEnabled;
    if (typeof setter !== 'function') {
      this.keepAwakeOverride = null;
      return;
    }
    void setter(enabled)
      .catch((error) => {
        log.warn('menubar keep-awake toggle failed', { error: errorMessage(error) });
      })
      .finally(() => {
        this.keepAwakeOverride = null;
        this.refreshUmedaState();
      });
  }

  private async refreshUmedaWorkState(): Promise<void> {
    if (!IS_UMEDA_CLIENT || !this.started) return;
    const seq = ++this.workReadSeq;
    const sessionAtStart = getActiveAppSession();
    const isCurrentSession = () => {
      if (!this.started || seq !== this.workReadSeq || isAppSessionBoundaryPending()) return false;
      const active = getActiveAppSession();
      return !!sessionAtStart.dataOwnerId
        && active.dataOwnerId === sessionAtStart.dataOwnerId
        && active.generation === sessionAtStart.generation;
    };
    if (!isCurrentSession() || activeSelfHostedRelay()?.authMode !== 'none' || !isWorkAvailableSafely()) {
      this.workItems = [];
      this.workSyncStatus = null;
      this.workOwnerId = null;
      this.workSessionGeneration = null;
      this.refreshUmedaState();
      return;
    }
    const items: WorkItemSummary[] = [];
    let syncStatus: WorkSyncStatus | null = null;
    try {
      let after: string | undefined;
      for (let page = 0; page < UMEDA_WORK_LIST_MAX_PAGES; page += 1) {
        if (!isCurrentSession()) return;
        const result = await executeWorkManagementRequest(
          { kind: 'user' },
          { operation: 'list', limit: 50, ...(after ? { after } : {}) },
        );
        if (!isCurrentSession()) return;
        if (result.ok === false || !Array.isArray(result.items)) break;
        items.push(...(result.items as WorkItemSummary[]));
        after = typeof result.next_after === 'string' && result.next_after.length > 0 ? result.next_after : undefined;
        if (!after) break;
      }
      const db = tryGetDbClient();
      if (db && isCurrentSession()) {
        const rawSync = await db.tx('umedaWork.replica', { operation: 'status' });
        if (!isCurrentSession()) return;
        if (rawSync && typeof rawSync === 'object' && typeof (rawSync as { conflict_count?: unknown }).conflict_count === 'number') {
          syncStatus = rawSync as unknown as WorkSyncStatus;
        }
      }
    } catch (error) {
      log.debug?.('menubar work sentinel read skipped', { error: errorMessage(error) });
      return;
    }
    if (!isCurrentSession()) return;
    this.workItems = items;
    this.workSyncStatus = syncStatus;
    this.workOwnerId = sessionAtStart.dataOwnerId;
    this.workSessionGeneration = sessionAtStart.generation;
    this.refreshUmedaState();
  }

  /** Unread changes must not wait for quota/history/network reads to finish. */
  private taskOverview(gate?: MenubarGate): Pick<MenubarView, 'activities' | 'attentionCount'> {
    const locale = getResolvedMainLocale();
    const activities = gate ? [] : buildMenubarActivities(
      getAgentIslandService()?.getTaskOverview() ?? [], this.overview.settings.privacy,
      createMenubarTranslate(locale, key => rawMainString(key, locale)),
    );
    return { activities, attentionCount: activities.filter(row => row.attention).length };
  }

  private publishTaskOverview(): void {
    if (!this.started || !this.lastView || this.lastView.gate || isAppSessionBoundaryPending()) return;
    const overview = this.taskOverview();
    if (JSON.stringify(this.lastView.activities) === JSON.stringify(overview.activities)) return;
    this.show({ ...this.lastView, ...overview });
  }

  /** Notifies once when everything usable drops to nearly empty; never on the first build. */
  private updateLowAlert(low: boolean, input: MenubarBuildInput): void {
    const previous = this.wasLow;
    this.wasLow = low;
    if (!low) {
      this.lowNotification?.close();
      this.lowNotification = null;
      return;
    }
    if (previous !== false || !this.overview.settings.lowAlert || !getDesktopNotificationsEnabled()) return;
    if (!Notification.isSupported()) return;
    const notification = new Notification({
      title: input.t('notify.lowTitle'),
      body: input.t('notify.lowBody'),
    });
    this.lowNotification = notification;
    const release = () => {
      if (this.lowNotification === notification) this.lowNotification = null;
    };
    notification.on('click', () => {
      release();
      if (this.started) this.presenter.open();
    });
    notification.on('close', release);
    notification.on('failed', (_event, error) => {
      log.warn('quota low alert failed', { error: String(error) });
      release();
    });
    notification.show();
  }

  private async runDetailAction(sourceId: string): Promise<void> {
    const action = this.lastView?.details[sourceId]?.action;
    if (!action) return;
    switch (action.kind) {
      case 'new-task':
        await this.openTaskWith(action.providerId);
        return;
      case 'open-billing':
        deepLink.openMainWindowBillingTopUp();
        return;
      case 'open-settings':
        deepLink.openMainWindowVoiceSettings('providers');
        return;
      case 'open-app':
        showMainWindow();
        return;
      case 'none':
        return;
    }
  }

  /** New task preselected on this account: the default model when it already uses it. */
  private async openTaskWith(providerId: string): Promise<void> {
    try {
      const { current, available } = await inspectAppDefaultModel();
      const route = current && current.providerId === providerId
        ? current
        : available.find((option) => option.route.providerId === providerId)?.route ?? null;
      if (route) applyNewMakerDraftRoute(route);
      else log.info('no model available for quota panel task', { providerId });
    } catch (error) {
      log.warn('quota panel could not preselect a model', { error: errorMessage(error) });
    }
    this.deps.openNewTask();
  }
}

function controlState(gate?: MenubarGate): Pick<MenubarView, 'remotelyControlled' | 'remoteControllerNames'> {
  const controllers = gate ? [] : getActiveControllers();
  return {
    remotelyControlled: controllers.length > 0,
    remoteControllerNames: controllers.map(controller => controller.name),
  };
}

function showMainWindow(): void {
  if (!deepLink.focusMainWindow?.()) app.focus({ steal: true });
}

function readKeepAwakeSafely(): boolean {
  try {
    return readDeviceLinkSettings().keepAwake;
  } catch {
    return false;
  }
}

function isWorkAvailableSafely(): boolean {
  try {
    return isWorkManagementAvailable();
  } catch {
    return false;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
