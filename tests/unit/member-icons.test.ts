import { describe, expect, it } from 'vitest';
import { memberIcon } from '../../apps/ui/src/host/kit/member-icons';

// 覆盖：apps/ui 成员官方图标（memberIcon 取头像地址）
describe('成员官方图标', () => {
  it('claude 有官方图标地址', () => {
    expect(memberIcon('claude')).not.toBe('');
  });

  it('antigravity-claude 按前缀认到 antigravity 的图标', () => {
    expect(memberIcon('antigravity-claude')).not.toBe('');
    expect(memberIcon('antigravity-claude')).toBe(memberIcon('antigravity'));
  });

  it('风用自己的应用图标', () => {
    expect(memberIcon('feng')).not.toBe('');
  });

  it('codex 还没有官方图标，给空串，界面画字印', () => {
    expect(memberIcon('codex')).toBe('');
  });

  it('不认识的编号和空编号都给空串', () => {
    expect(memberIcon('')).toBe('');
    expect(memberIcon('没这个成员')).toBe('');
  });
});
