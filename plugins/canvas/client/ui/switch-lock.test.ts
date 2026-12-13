import { describe, expect, it } from 'vitest';
import { IMPORT_SWITCH_NOTE, switchBlocked } from './switch-lock';

describe('导入图片时不让换画布', () => {
  it('正在导入时换到别的画布不让换，留在当前这张不算换', () => {
    expect(switchBlocked('乙', '甲', true)).toBe(true);
    expect(switchBlocked('甲', '甲', true)).toBe(false);
  });

  it('导完（或没成）放开', () => {
    expect(switchBlocked('乙', '甲', false)).toBe(false);
  });

  it('灰掉时写的原因', () => {
    expect(IMPORT_SWITCH_NOTE).toBe('正在导入图片，导完再换画布');
  });
});
