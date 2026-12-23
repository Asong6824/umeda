import { BookOpen, Feather, Home, Laptop, LayoutDashboard, Library, ListTodo, Monitor, Plug, Search, Settings, type LucideIcon } from 'lucide-react-native';
import { Pressable, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Text } from '@/components/AppText';
import { fontWeight, iconSize, iconStroke, lineHeight, radius, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';

export const primaryNavigationEntries = [
  { path: '/', label: 'umedaWork.home.title', icon: Home, group: 'work' },
  { path: '/work', label: 'umedaWork.title', icon: ListTodo, group: 'work' },
  { path: '/workbench', label: 'umedaWork.workbench', icon: LayoutDashboard, group: 'work' },
  { path: '/creation', label: 'umedaCreation.title', icon: Feather, group: 'work' },
  { path: '/vault', label: 'files.vault.title', icon: Library, group: 'knowledge' },
  { path: '/bookshelf', label: 'umedaWork.bookshelf', icon: BookOpen, group: 'knowledge' },
  { path: '/devices', label: 'umedaWork.home.remoteTasks', icon: Monitor, group: 'computer' },
  { command: 'search', label: 'devices.list.menu.search', icon: Search, group: 'computer' },
  { path: '/plugins', label: 'plugins.title', icon: Plug, group: 'computer' },
  { path: '/devices/manage', label: 'devices.management.title', icon: Laptop, group: 'settings' },
  { path: '/settings', label: 'devices.list.menu.settings', icon: Settings, group: 'settings' },
] as const satisfies ReadonlyArray<({ path: string } | { command: 'search' }) & { label: string; icon: LucideIcon; group: string }>;
export type PrimaryPath = Extract<typeof primaryNavigationEntries[number], { path: string }>['path'];

export function PrimaryNavigationMenu({
  path,
  navigate,
  onOpenSearch,
  compact = false,
  section = 'all',
}: {
  path: string;
  navigate(path: PrimaryPath): void;
  onOpenSearch(): void;
  compact?: boolean;
  section?: 'all' | 'primary' | 'footer';
}) {
  const { t } = useTranslation(), { colors } = useTheme(), styles = useThemedStyles(makeStyles);
  const activePath = primaryNavigationEntries.reduce<PrimaryPath | null>((match, entry) => 'path' in entry
    && (entry.path === path || (entry.path !== '/' && path.startsWith(`${entry.path}/`)))
    && entry.path.length > (match?.length ?? 0) ? entry.path : match, null)
    ?? (path.startsWith('/sessions/') || path.startsWith('/companions/') ? '/devices' : path);
  const entries = section === 'all'
    ? primaryNavigationEntries
    : primaryNavigationEntries.filter(entry => section === 'footer' ? entry.group === 'settings' : entry.group !== 'settings');

  return (
    <View style={compact ? styles.compactList : styles.list}>
      {entries.map((entry, index) => {
        const selected = 'path' in entry && entry.path === activePath;
        const id = 'path' in entry ? entry.path : '/search';
        const Icon = entry.icon;
        const showDivider = index > 0 && entry.group !== entries[index - 1].group;
        return (
          <View key={id} style={compact ? styles.compactItemWrap : undefined}>
            {showDivider ? <View style={compact ? styles.compactDivider : styles.divider} /> : null}
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={t(entry.label)}
              testID={`primaryNavigation.${id}`}
              onPress={() => 'path' in entry ? navigate(entry.path) : onOpenSearch()}
              style={({ pressed }) => [
                compact ? styles.compactRow : styles.row,
                selected && styles.selected,
                pressed && !selected && styles.pressed,
              ]}
            >
              <Icon
                color={selected ? colors.activeGlyph : colors.textSecondary}
                size={compact ? iconSize.lg : iconSize.md}
                strokeWidth={iconStroke.regular}
              />
              {!compact ? (
                <Text numberOfLines={1} style={selected ? styles.labelSelected : styles.label}>
                  {t(entry.label)}
                </Text>
              ) : null}
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  list: { gap: spacing.xs },
  compactList: { alignItems: 'center', gap: spacing.xs },
  compactItemWrap: { alignItems: 'center' },
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
  },
  compactRow: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
  },
  selected: {
    backgroundColor: colors.surfaceChip,
    borderColor: colors.borderTranslucent,
  },
  pressed: {
    backgroundColor: colors.surfaceChip,
  },
  label: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  labelSelected: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.border,
    marginVertical: spacing.sm,
    marginHorizontal: spacing.xs,
  },
  compactDivider: {
    width: 24,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.border,
    marginVertical: spacing.xs,
  },
});
