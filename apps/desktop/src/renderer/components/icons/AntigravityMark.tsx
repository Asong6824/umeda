/**
 * AntigravityMark — Official Google Antigravity monochrome silhouette mark.
 *
 * Matches the installed Antigravity.app icon geometry in a 24x24 viewBox with
 * `fill="currentColor"` so Light & Dark themes and active/muted states inherit
 * semantic tokens automatically (matching ClaudeMark / CodexMark / PiMark).
 */

export const ANTIGRAVITY_MARK_PATH =
  'M19.94 20.59c1.09.82 2.73.27 1.23-1.23C16.67 15 17.62 3 12.03 3S7.39 15 2.89 19.36c-1.64 1.64.14 2.05 1.23 1.23c4.23-2.86 3.95-7.91 7.91-7.91s3.68 5.05 7.91 7.91z';

interface AntigravityMarkProps {
  size?: number;
  className?: string;
  variant?: 'mono' | 'brand';
}

export function AntigravityMark({ size = 14, className }: AntigravityMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden
      data-ink-icon=""
    >
      <path d={ANTIGRAVITY_MARK_PATH} fill="currentColor" />
    </svg>
  );
}
