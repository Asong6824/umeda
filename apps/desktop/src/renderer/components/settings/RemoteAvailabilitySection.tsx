/**
 * RemoteAvailabilitySection —— 远程连接页的「保持工作」区块。
 *
 * 将原本分散在「通用 → 应用行为」里的无人值守/常驻可用开关收口到「远程连接」页：
 *  1. 保持电脑唤醒（keepAwake）：跨平台阻止系统休眠，允许熄屏/锁屏。
 *  2. 离开时继续工作（awayGuard，macOS 14+）：任务/远控期间不熄屏，离开后由防窥遮罩覆盖，
 *     本机一有输入即系统锁屏。
 *  3. 离开多久后遮住屏幕（awayGuardDelay，macOS 14+，开启离开时继续工作后展示）。
 */

import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Switch } from '@/components/ui/switch';
import {
  SETTINGS_HINT,
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from '@/components/ui/settings-rows';
import { useKeepAwakeSetting } from '@/hooks/useKeepAwakeSetting';
import { useAwayGuardSetting } from '@/hooks/useAwayGuardSetting';
import { isAwayGuardDelaySeconds } from '../../../shared/awayGuard';
import { remoteControlSettings } from './RemoteControlSection.settings-search';
import { useSettingDefinition } from './useSettingDefinition';

export function RemoteAvailabilitySection() {
  const { keepAwake, setKeepAwake } = useKeepAwakeSetting();
  const awayGuard = useAwayGuardSetting();
  const { t } = useTranslation();

  const keepAwakeSetting = useSettingDefinition(remoteControlSettings.devicesKeepAwake);
  const awayGuardSetting = useSettingDefinition(remoteControlSettings.awayGuard);
  const awayGuardDelaySetting = useSettingDefinition(remoteControlSettings.awayGuardDelay);

  const rows: { key: string; node: ReactNode }[] = [
    {
      key: 'keep-awake',
      node: (
        <SettingsRow
          {...keepAwakeSetting.anchorProps}
          title={keepAwakeSetting.title}
          hint={<span className="whitespace-pre-line">{keepAwakeSetting.description}</span>}
          trailing={
            <Switch
              {...keepAwakeSetting.controlProps}
              checked={keepAwake}
              onCheckedChange={(v) => void setKeepAwake(v)}
              aria-label={keepAwakeSetting.title}
            />
          }
        />
      ),
    },
  ];

  if (awayGuard.available) {
    rows.push({
      key: 'away-guard',
      node: (
        <SettingsRow
          {...awayGuardSetting.anchorProps}
          title={awayGuardSetting.title}
          hint={
            <span className="flex flex-col gap-1">
              <span className="whitespace-pre-line">{awayGuardSetting.description}</span>
              <div className="flex flex-col items-start gap-2 pt-1">
                {awayGuard.preview === 'permission' ||
                (awayGuard.state?.enabled && awayGuard.state.permission === 'missing') ? (
                  <p className={SETTINGS_HINT} role="status">
                    {t('settings.windowBehavior.awayGuard.permission')}
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center gap-2" aria-live="polite">
                  <Button
                    data-settings-search-action="Shows the away cover now so the owner can check locking and unlocking"
                    variant="secondary"
                    size="sm"
                    type="button"
                    disabled={awayGuard.preview === 'starting'}
                    onClick={() => void awayGuard.startPreview()}
                  >
                    {t('settings.windowBehavior.awayGuard.preview')}
                  </Button>
                  {awayGuard.preview === 'starting' ? (
                    <p className={SETTINGS_HINT}>
                      {t('settings.windowBehavior.awayGuard.previewStarting')}
                    </p>
                  ) : awayGuard.preview === 'unavailable' ? (
                    <p className={SETTINGS_HINT} role="alert">
                      {t('settings.windowBehavior.awayGuard.previewUnavailable')}
                    </p>
                  ) : null}
                </div>
              </div>
            </span>
          }
          trailing={
            <Switch
              {...awayGuardSetting.controlProps}
              checked={awayGuard.state?.enabled === true}
              disabled={awayGuard.busy}
              onCheckedChange={(enabled) => void awayGuard.setEnabled(enabled)}
              aria-label={awayGuardSetting.title}
            />
          }
        />
      ),
    });
  }

  if (awayGuard.available && awayGuard.state?.enabled) {
    rows.push({
      key: 'away-guard-delay',
      node: (
        <SettingsRow
          className="cindy-segmented-row"
          title={
            <span {...awayGuardDelaySetting.anchorProps}>{awayGuardDelaySetting.title}</span>
          }
          hint={awayGuardDelaySetting.description}
          trailing={
            <SegmentedControl
              {...awayGuardDelaySetting.controlProps}
              aria-label={awayGuardDelaySetting.title}
              value={String(awayGuard.state.delaySeconds ?? 'system')}
              onValueChange={(value) => {
                const seconds = Number(value);
                void awayGuard.setDelay(isAwayGuardDelaySeconds(seconds) ? seconds : null);
              }}
              options={awayGuardDelaySetting.options}
            />
          }
        />
      ),
    });
  }

  return (
    <SettingsSection title={t('settings.remoteControl.sections.availability')}>
      <SettingsCard>
        {rows.map((row) => (
          <Fragment key={row.key}>{row.node}</Fragment>
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
