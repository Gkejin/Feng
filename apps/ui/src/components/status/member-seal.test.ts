import { describe, expect, it } from 'vitest';
import type { MemberLook } from '@host';
import { memberSeal } from './member-seal';

const look = (memberId: string): MemberLook => ({
  label: memberId === 'claude-code' ? 'Claude Code' : memberId,
  color: memberId === 'claude-code' ? 'var(--c-member-3)' : 'var(--c-member-5)',
  icon: '',
});

describe('成员印章：用成员自己的颜色和印章字，跟额度卡片、右栏一样', () => {
  it('颜色照成员自己的，不一律用第一种成员色', () => {
    expect(memberSeal(look, 'claude-code', 'Claude Code').background).toBe('var(--c-member-3)');
    expect(memberSeal(look, 'feng', '风').background).toBe('var(--c-member-5)');
  });

  it('印章字照 sealText：英文多词取首字母，中文取第一个字', () => {
    expect(memberSeal(look, 'claude-code', 'Claude Code').text).toBe('CC');
    expect(memberSeal(look, 'feng', '风').text).toBe('风');
  });
});
