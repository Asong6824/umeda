import { describe, expect, it } from 'vitest';
import { formatCompactMetric } from '../creationStudio';

// Bug: totals above 1e8 rendered as "123456.9w" in the Creation works list and summary line.
describe('formatCompactMetric', () => {
  it('keeps counts short across the 万 → 亿 boundary', () => {
    expect(formatCompactMetric(0)).toBe('0');
    expect(formatCompactMetric(123_456)).toBe('12.3w');
    expect(formatCompactMetric(1_234_579_890)).toBe('12.35亿');
    expect(formatCompactMetric(100_000_000)).toBe('1亿');
  });
});
