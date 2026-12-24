import { Image, StyleSheet, View } from 'react-native';
import { Text } from '@/components/AppText';
import { UmedaOtterMark } from '@/components/UmedaOtterMark';
import { useThemedStyles, type ThemeColors } from '@/theme';
import { fontWeight, lineHeight, radius, typeScale } from '@/theme/tokens';

/** Sentinel URI resolved locally to the pure backgroundless terracotta sea otter SVG mark. */
export const UMEDA_BRAND_AVATAR_URI = 'umeda://brand/mark';

/**
 * 账号头像(设置页头部、左侧抽屉、账号切换列表共用)。
 * - 品牌标记(`UMEDA_BRAND_AVATAR_URI`):无底色透明纯 SVG 陶土海獭,直接融入页面;
 * - 有图:圆形裁切;
 * - 无图:取名称首字母(大写),同一套字重 600 + textPrimary,只随尺寸换字号档;
 * - 尺寸两档:`large`(56,设置页账号头部)与 `regular`(44,抽屉 / 列表行)。
 * 浮起面按规范带 1px 描边,不靠 surfaceElevated 的色差分层。
 */
export type MobileUserAvatarSize = 'large' | 'regular';

const AVATAR_DIMENSION: Record<MobileUserAvatarSize, number> = {
  large: 56,
  regular: 44,
};

const BRAND_MARK_DIMENSION: Record<MobileUserAvatarSize, number> = {
  large: 46,
  regular: 32,
};

function mobileUserAvatarInitial(name: string | null | undefined): string {
  // Whole code point, so a name starting with an emoji or astral character stays intact.
  return (Array.from(name?.trim() ?? '')[0] ?? '?').toUpperCase();
}

export function MobileUserAvatar({
  imageUrl,
  name,
  size = 'regular',
  testID,
}: {
  imageUrl?: string | null;
  name: string | null | undefined;
  size?: MobileUserAvatarSize;
  testID?: string;
}) {
  const styles = useThemedStyles(makeStyles);
  const dimension = AVATAR_DIMENSION[size];
  if (imageUrl === UMEDA_BRAND_AVATAR_URI) {
    const markSize = BRAND_MARK_DIMENSION[size];
    return (
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.brandSlot, { height: markSize, width: markSize }]}
        testID={testID}
      >
        <UmedaOtterMark dimension={markSize} testID={testID ? `${testID}.otterMark` : 'umeda.otterMark'} />
      </View>
    );
  }
  const source = imageUrl ? { uri: imageUrl } : null;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.avatar, { height: dimension, width: dimension }]}
      testID={testID}
    >
      {source ? (
        <Image source={source} style={{ height: dimension, width: dimension }} />
      ) : (
        <Text style={size === 'large' ? styles.initialLarge : styles.initialRegular}>
          {mobileUserAvatarInitial(name)}
        </Text>
      )}
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    brandSlot: {
      alignItems: 'center',
      flexShrink: 0,
      justifyContent: 'center',
    },
    avatar: {
      alignItems: 'center',
      backgroundColor: colors.surfaceElevated,
      borderColor: colors.border,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      flexShrink: 0,
      justifyContent: 'center',
      overflow: 'hidden',
    },
    initialLarge: {
      color: colors.textPrimary,
      fontSize: typeScale.title,
      fontWeight: fontWeight.semibold,
      lineHeight: lineHeight.title,
    },
    initialRegular: {
      color: colors.textPrimary,
      fontSize: typeScale.subtitle,
      fontWeight: fontWeight.semibold,
      lineHeight: lineHeight.subtitle,
    },
  });
