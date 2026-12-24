import type { SVGProps } from 'react';
import { cn } from '@/lib/utils';

/**
 * Pure backgroundless Umeda S2-C1 terracotta sea otter brand mark.
 * Uses the exact vector silhouette shared with `umeda-wordmark-*.svg` and
 * Mobile's `UmedaOtterMark`, colored via `--accent-emphasis` (Light `#B4502C` /
 * Dark `#E0805C`) with a transparent eye cutout (`fillRule="evenodd"`).
 */
export const UMEDA_OTTER_PATH =
  'M 9.25 2.02 C 11.45 2.02, 12.95 2.68, 13.85 3.78 C 14.55 4.24, 16.28 4.58, 16.28 5.62 C 16.28 6.86, 15.65 7.82, 14.58 8.24 C 13.62 8.88, 12.05 8.95, 11.12 9.65 C 10.35 10.55, 12.60 13.85, 13.06 15.96 C 8.55 15.96, 4.45 14.55, 1.74 12.40 C 2.85 10.65, 2.98 6.22, 4.18 4.92 C 3.30 4.16, 4.22 2.78, 5.72 3.42 C 6.68 2.40, 7.85 2.02, 9.25 2.02 Z M 12.37 4.74 A 0.62 0.62 0 1 0 11.13 4.74 A 0.62 0.62 0 1 0 12.37 4.74 Z';

export const UMEDA_OTTER_VIEWBOX = '1.2 1.5 15.6 15.0';

/** Build a transparent pure-SVG data URL (e.g. for canvas portrait export). */
export function umedaOtterSvgDataUrl(fillColor: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${UMEDA_OTTER_VIEWBOX}"><path fill="${fillColor}" fill-rule="evenodd" clip-rule="evenodd" d="${UMEDA_OTTER_PATH}"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export interface UmedaOtterMarkProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  size?: number;
}

export function UmedaOtterMark({ size, className, style, ...rest }: UmedaOtterMarkProps) {
  return (
    <svg
      aria-hidden="true"
      viewBox={UMEDA_OTTER_VIEWBOX}
      width={size}
      height={size}
      fill="none"
      className={cn('shrink-0 select-none', className)}
      style={style}
      {...rest}
    >
      <path
        d={UMEDA_OTTER_PATH}
        fill="var(--accent-emphasis, currentColor)"
        fillRule="evenodd"
        clipRule="evenodd"
      />
    </svg>
  );
}
