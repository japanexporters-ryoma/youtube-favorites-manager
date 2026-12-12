import { describe, it, expect } from 'vitest';
import { nextQuotaReset } from '../src/lib/quota';

describe('nextQuotaReset', () => {
  it('冬（太平洋標準時）は日本時間17時台にリセット', () => {
    // 2026-12-12 22:31 JST = 13:31Z = 05:31 PST
    const now = Date.parse('2026-12-12T13:31:00Z');
    expect(new Date(nextQuotaReset(now)).toISOString()).toBe('2026-12-13T08:02:00.000Z'); // 17:02 JST
  });
  it('リセット直前でも次の0時を返す', () => {
    const now = Date.parse('2026-12-13T07:59:59Z'); // 23:59:59 PST
    expect(new Date(nextQuotaReset(now)).toISOString()).toBe('2026-12-13T08:02:00.000Z');
  });
  it('夏（太平洋夏時間）は日本時間16時台', () => {
    const now = Date.parse('2026-07-01T00:00:00Z'); // 17:00 PDT 6/30
    expect(new Date(nextQuotaReset(now)).toISOString()).toBe('2026-07-01T07:02:00.000Z');
  });
});
