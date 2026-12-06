import { ActivityIndicator, Image, StyleSheet, View } from 'react-native';
import { resolveAppearanceScheme, type AppearanceSchemeId } from '@cindy/maker-shared/appearance-scheme';
import { MobileLoginHandoffStage } from '@/components/MobileLoginHandoffStage';
import { spacing, useTheme, useThemedStyles, type ThemeColors } from '@/theme';

const lightLockup = require('../../assets/umeda/lockup-light.png');
const darkLockup = require('../../assets/umeda/lockup-dark.png');

/** App-level brand surface; native launch screen and OS identity remain build-time. */
export function AppearanceBrand({ schemeId, accessibilityLabel }: {
  schemeId?: AppearanceSchemeId;
  accessibilityLabel: string;
}) {
  const styles = useThemedStyles(makeStyles);
  const { colors, mode } = useTheme();
  const selected = resolveAppearanceScheme(schemeId);
  if (selected.brandStyle === 'illustrated') {
    return <MobileLoginHandoffStage accessibilityLabel={accessibilityLabel} testID="startup.splash" />;
  }
  return (
    <View style={styles.splash} testID="startup.splash">
      <Image accessible accessibilityLabel={accessibilityLabel} accessibilityIgnoresInvertColors source={mode === 'dark' ? darkLockup : lightLockup} resizeMode="contain" style={styles.hero} />
      <ActivityIndicator color={colors.textSecondary} />
    </View>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  splash: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.lg, backgroundColor: colors.surface },
  hero: { width: 250, height: 67 },
});
