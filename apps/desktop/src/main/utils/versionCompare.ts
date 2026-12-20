export function parseAppUpdateVersion(raw: string | undefined | null): [number, number, number] | null {
  if (typeof raw !== 'string') return null;
  const match = /^\s*v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?\s*$/.exec(raw);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareAppUpdateVersions(
  a: string | undefined | null,
  b: string | undefined | null,
): 'older' | 'same' | 'newer' | 'invalid' {
  const pa = parseAppUpdateVersion(a);
  const pb = parseAppUpdateVersion(b);
  if (!pa || !pb) return 'invalid';
  for (let i = 0; i < 3; i++) {
    if (pa[i] < pb[i]) return 'older';
    if (pa[i] > pb[i]) return 'newer';
  }
  return 'same';
}
