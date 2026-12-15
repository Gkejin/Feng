import { describe, expect, it } from 'vitest';
import { EXPLICIT_FLAG, fullRunAllowed } from '../../scripts/unit-all.mjs';

describe('本机全量单测拦一手', () => {
  it('本机没设开关就不放行', () => {
    expect(fullRunAllowed({}, [])).toBe(false);
    expect(fullRunAllowed({ CI: '' }, [])).toBe(false);
  });

  it('云端、设了 FENG_ALL_UNITS=1 或明着要全跑才放行', () => {
    expect(fullRunAllowed({ CI: 'true' }, [])).toBe(true);
    expect(fullRunAllowed({ FENG_ALL_UNITS: '1' }, [])).toBe(true);
    expect(fullRunAllowed({}, [EXPLICIT_FLAG])).toBe(true);
  });
});
