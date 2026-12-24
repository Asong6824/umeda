import { ErrorNotice } from '@/components/ErrorNotice';
import { useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/auth/AuthContext';
import { Text } from '@/components/AppText';
import { MainWindowActionButton } from '@/components/MobilePrimitives';
import { mobileInteractionStyles } from '@/components/mobileInteractionStyles';
import { DeviceManagementDialogs } from '@/device-link/DeviceManagementDialogs';
import { platformLabel, toDeviceListItem } from '@/device-link/devices';
import { useRevokedDevices } from '@/device-link/revokedDevicesStore';
import { useDeviceManagement } from '@/device-link/useDeviceManagement';
import {
  SimpleStackHeader,
  simpleScrollInsetProps,
  simpleScrollScreenSafeAreaEdges,
} from '@/platform/chrome';
import { ActionInfoRow, InfoRow, SettingsGroup } from '@/session/SettingsGroupRows';
import { goBackGuarded } from '@/utils/backGuard';
import { useGuardedPush } from '@/utils/useGuardedPush';
import { useTheme, useThemedStyles, iconSize, iconStroke, type ThemeColors } from '@/theme';
import { Monitor } from 'lucide-react-native';
import { fontWeight, lineHeight, spacing, typeScale } from '@/theme/tokens';

export default function DeviceInformationScreen() {
  const { accountGeneration } = useAuth();
  const { deviceId } = useLocalSearchParams<{ deviceId: string }>();
  return (
    <DeviceInformationContent
      key={`${accountGeneration}:${deviceId}`}
      deviceId={deviceId}
    />
  );
}

function DeviceInformationContent({ deviceId }: { deviceId: string }) {
  const { apiFetch } = useAuth();
  const manager = useDeviceManagement(apiFetch, useIsFocused());
  const revoked = useRevokedDevices();
  const { t } = useTranslation();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const push = useGuardedPush();
  const back = useCallback(() => goBackGuarded(router), [router]);
  const device = manager.devices.find((item) => item.deviceId === deviceId);
  const presentation = device
    ? toDeviceListItem(device, Date.now(), revoked)
    : null;
  const unknown = t('devices.management.unknown');
  const fields: Array<[string, string]> = device
    ? [
        ['name', device.name],
        ['status', presentation?.statusLabel ?? unknown],
        [
          'platform',
          device.platform ? platformLabel(device.platform) : unknown,
        ],
        ['model', device.deviceInfo?.modelLabel ?? unknown],
        ['systemVersion', device.deviceInfo?.osVersion ?? unknown],
        ['appVersion', device.appVersion ?? unknown],
        ['cpu', device.deviceInfo?.cpuLabel ?? unknown],
        [
          'memory',
          device.deviceInfo?.memoryGb
            ? `${device.deviceInfo.memoryGb} GB`
            : unknown,
        ],
        [
          'lastSeen',
          device.online
            ? t('devices.management.currentlyOnline')
            : presentation?.state === 'offline'
              ? presentation.statusDetail
              : unknown,
        ],
        ['deviceId', device.deviceId],
      ]
    : [];
  const busy = manager.loading || manager.renameSaving || manager.deleteSaving;
  return (
    <SafeAreaView
      edges={simpleScrollScreenSafeAreaEdges()}
      style={styles.screen}
      testID="deviceInformation.screen"
    >
      <SimpleStackHeader
        right={device && presentation?.canOpen ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('remoteDesktop.title')}
            onPress={() => push({ pathname: '/devices/desktop/[deviceId]', params: { deviceId, deviceName: device.name } })}
            testID="deviceInformation.remoteDesktop"
            style={({ pressed }) => [styles.headerButton, pressed && mobileInteractionStyles.pressed]}
          >
            <Monitor color={colors.textPrimary} size={iconSize.xl} strokeWidth={iconStroke.regular} />
          </Pressable>
        ) : undefined}
        title={device?.name ?? t('devices.management.details')}
        backTestID="deviceInformation.back"
        onBack={back}
      />
      <ScrollView
        {...simpleScrollInsetProps}
        contentContainerStyle={styles.content}
        style={styles.scroll}
      >
        {manager.loading && !device ? (
          <ActivityIndicator color={colors.textSecondary} style={styles.loading} />
        ) : null}
        {manager.error ? (
          <ErrorNotice accessibilityRole="alert" style={styles.errorBlock} message={manager.error}>
            <MainWindowActionButton
              action={{
                busy: manager.loading,
                label: t('devices.management.retry'),
                onPress: manager.refresh,
                testID: 'deviceInformation.retry',
              }}
              style={styles.retryButton}
            />
          </ErrorNotice>
        ) : null}
        {!device && !manager.loading && !manager.error ? (
          <Text style={styles.notFound}>
            {t('devices.management.notFound')}
          </Text>
        ) : null}
        {device ? (
          <>
            <SettingsGroup title={t('devices.management.details')}>
              {fields.map(([key, value]) => (
                <InfoRow
                  key={key}
                  label={t(`devices.management.fields.${key}`)}
                  testID={`deviceInformation.field.${key}`}
                  value={value}
                />
              ))}
            </SettingsGroup>
            {presentation?.canOpen ? (
              <SettingsGroup>
                <ActionInfoRow
                  accessibilityLabel={t('devices.list.menu.showDeviceTasks')}
                  label={t('devices.list.menu.showDeviceTasks')}
                  onPress={() =>
                    push({
                      pathname: '/devices/[deviceId]',
                      params: { deviceId, name: device.name },
                    })
                  }
                  testID="deviceInformation.tasks"
                />
                <ActionInfoRow
                  accessibilityLabel={t('remoteDesktop.title')}
                  label={t('remoteDesktop.title')}
                  onPress={() => push({ pathname: '/devices/desktop/[deviceId]', params: { deviceId, deviceName: device.name } })}
                  testID="deviceInformation.remoteDesktopRow"
                />
              </SettingsGroup>
            ) : null}
            <SettingsGroup>
              <ActionInfoRow
                accessibilityLabel={t('devices.list.menu.renameDevice')}
                chevron={false}
                disabled={busy}
                label={t('devices.list.menu.renameDevice')}
                onPress={() => {
                  if (!busy) manager.openRename(device);
                }}
                testID="deviceInformation.rename"
              />
              <ActionInfoRow
                accessibilityLabel={t('devices.management.deleteDevice')}
                chevron={false}
                destructive
                disabled={busy}
                label={t('devices.management.deleteDevice')}
                onPress={() => {
                  if (!busy) manager.openDelete(device);
                }}
                testID="deviceInformation.delete"
              />
            </SettingsGroup>
          </>
        ) : null}
      </ScrollView>
      <DeviceManagementDialogs manager={manager} onDeleted={back} />
    </SafeAreaView>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  screen: { backgroundColor: colors.surface, flex: 1 },
  scroll: { flex: 1 },
  content: { gap: spacing.xl, paddingHorizontal: spacing.lg, paddingTop: spacing.lg, paddingBottom: spacing.xxl },
  headerButton: { alignItems: 'center', height: 44, justifyContent: 'center', width: 44 },
  loading: { paddingVertical: spacing.lg },
  errorBlock: { marginBottom: spacing.md },
  retryButton: { alignSelf: 'flex-start' },
  notFound: { color: colors.textSecondary, fontSize: typeScale.footnote, fontWeight: fontWeight.regular, lineHeight: lineHeight.caption, paddingVertical: spacing.md },
});
