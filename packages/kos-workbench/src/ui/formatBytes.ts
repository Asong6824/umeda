/**
 * 字节数的统一写法：B / KB / MB / GB，1024 进制，KB／MB 保留 1 位小数，GB 保留 2 位。
 * 口径与 Desktop 渲染层全应用在用的 `formatBytes`
 * （`apps/desktop/src/renderer/features/cc-agent/workdir-browse/lib/fileMeta.ts`）逐字一致，
 * 让同一个字节数在数据看板与设置页读出同一个字符串，不出现 33.8 MB 与 33.76 MiB 并存。
 */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
