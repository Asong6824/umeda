import Svg, { Path } from 'react-native-svg';
import { useTheme } from '@/theme';

/**
 * Pure backgroundless Umeda S2-C1 terracotta sea otter brand mark.
 * Shares the exact vector geometry with `umeda-wordmark-*.svg` and Desktop's
 * `UmedaOtterMark`, filled via the active theme's terracotta brand token
 * (`colors.activeGlyph`: `#B4502C` light / `#E0805C` dark) with transparent
 * eye cutout (`fillRule="evenodd"`) so it blends directly into any surface.
 */
export const UMEDA_OTTER_PATH =
  'M 9.25 2.02 C 11.45 2.02, 12.95 2.68, 13.85 3.78 C 14.55 4.24, 16.28 4.58, 16.28 5.62 C 16.28 6.86, 15.65 7.82, 14.58 8.24 C 13.62 8.88, 12.05 8.95, 11.12 9.65 C 10.35 10.55, 12.60 13.85, 13.06 15.96 C 8.55 15.96, 4.45 14.55, 1.74 12.40 C 2.85 10.65, 2.98 6.22, 4.18 4.92 C 3.30 4.16, 4.22 2.78, 5.72 3.42 C 6.68 2.40, 7.85 2.02, 9.25 2.02 Z M 12.37 4.74 A 0.62 0.62 0 1 0 11.13 4.74 A 0.62 0.62 0 1 0 12.37 4.74 Z';

export const UMEDA_OTTER_VIEWBOX = '1.2 1.5 15.6 15.0';

export interface UmedaOtterMarkProps {
  /** Override fill color; defaults to `useTheme().colors.activeGlyph` (terracotta). */
  color?: string;
  /** Rendered mark width & height in logical points. */
  dimension: number;
  testID?: string;
}

export function UmedaOtterMark({ color, dimension, testID = 'umeda.otterMark' }: UmedaOtterMarkProps) {
  const { colors } = useTheme();
  return (
    <Svg
      accessible={false}
      height={dimension}
      testID={testID}
      viewBox={UMEDA_OTTER_VIEWBOX}
      width={dimension}
    >
      <Path
        clipRule="evenodd"
        d={UMEDA_OTTER_PATH}
        fill={color ?? colors.activeGlyph}
        fillRule="evenodd"
      />
    </Svg>
  );
}
