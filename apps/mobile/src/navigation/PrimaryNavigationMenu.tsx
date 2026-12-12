import { BookOpen, Home, LayoutDashboard, Library, ListTodo, Monitor, Plug, Search, type LucideIcon } from 'lucide-react-native';
import { Pressable, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Settings } from 'lucide-react-native';
import { Text } from '@/components/AppText';
import { fontWeight, iconSize, iconStroke, lineHeight, radius, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';

export const primaryNavigationEntries = [
  { path: '/', label: 'umedaWork.home.title', icon: Home, group: 'work' },
  { path: '/work', label: 'umedaWork.title', icon: ListTodo, group: 'work' },
  { path: '/workbench', label: 'umedaWork.workbench', icon: LayoutDashboard, group: 'work' },
  { path: '/vault', label: 'files.vault.title', icon: Library, group: 'knowledge' },
  { path: '/bookshelf', label: 'umedaWork.bookshelf', icon: BookOpen, group: 'knowledge' },
  { path: '/devices', label: 'umedaWork.home.remoteTasks', icon: Monitor, group: 'computer' },
  { command: 'search', label: 'devices.list.menu.search', icon: Search, group: 'computer' },
  { path: '/plugins', label: 'plugins.title', icon: Plug, group: 'computer' },
  { path: '/devices/manage', label: 'devices.management.title', icon: Monitor, group: 'settings' },
  { path: '/settings', label: 'devices.list.menu.settings', icon: Settings, group: 'settings' },
] as const satisfies ReadonlyArray<({ path: string } | { command: 'search' }) & { label: string; icon: LucideIcon; group: string }>;
export type PrimaryPath = Extract<typeof primaryNavigationEntries[number], { path: string }>['path'];

export function PrimaryNavigationMenu({ path, navigate, onOpenSearch }: { path: string; navigate(path: PrimaryPath): void; onOpenSearch(): void }) {
  const { t } = useTranslation(), { colors } = useTheme(), styles = useThemedStyles(makeStyles);
  const activePath = primaryNavigationEntries.reduce<PrimaryPath | null>((match, entry) => 'path' in entry
    && (entry.path === path || (entry.path !== '/' && path.startsWith(`${entry.path}/`)))
    && entry.path.length > (match?.length ?? 0) ? entry.path : match, null)
    ?? (path.startsWith('/sessions/') || path.startsWith('/companions/') ? '/devices' : path);
  return <View>{primaryNavigationEntries.map((entry, index) => {
    const selected = 'path' in entry && entry.path === activePath;
    const id = 'path' in entry ? entry.path : '/search';
    const Icon = entry.icon;
    return <View key={id}>
      {index > 0 && entry.group !== primaryNavigationEntries[index - 1].group ? <View style={styles.divider} /> : null}
      <Pressable accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={t(entry.label)}
        testID={`primaryNavigation.${id}`} onPress={() => 'path' in entry ? navigate(entry.path) : onOpenSearch()}
        style={({ pressed }) => [styles.row, (selected || pressed) && styles.selected]}>
        <Icon color={selected ? colors.textPrimary : colors.textSecondary} size={iconSize.md} strokeWidth={iconStroke.regular} />
        <Text numberOfLines={1} style={styles.label}>{t(entry.label)}</Text>
      </Pressable>
    </View>;
  })}</View>;
}
const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radius.control },
  selected: { backgroundColor: colors.surfaceChip },
  label: { flex: 1, fontSize: typeScale.body, lineHeight: lineHeight.body, fontWeight: fontWeight.medium, color: colors.textPrimary },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginVertical: spacing.md },
});
