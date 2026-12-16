import { describe, expect, it } from 'vitest';
import { avatarKindOf, canHaveAvatar, splitDataUrl, uploadedAt } from './avatar-upload';

describe('换头像（走查第 32 条）', () => {
  it('风自己、在册成员、自加成员各记成后端认的那一种', () => {
    expect(avatarKindOf('feng')).toBe('guardian');
    expect(avatarKindOf('claude')).toBe('official');
    expect(avatarKindOf('guest-1')).toBe('custom-member');
  });

  it('编号里有后端不收的字就不给入口', () => {
    expect(canHaveAvatar('g-mention_1')).toBe(true);
    expect(canHaveAvatar('小组')).toBe(false);
    expect(canHaveAvatar('')).toBe(false);
  });

  it('数据网址拆成类型和 base64', () => {
    expect(splitDataUrl('data:image/png;base64,AAAA')).toEqual({
      mimeType: 'image/png',
      base64: 'AAAA',
    });
    expect(splitDataUrl('不是数据网址')).toEqual({ mimeType: '', base64: '' });
  });

  it('基座回的视图：换过回换的时刻，默认图标回空', () => {
    expect(uploadedAt({ source: 'uploaded', avatar: { updatedAt: 42 } })).toBe(42);
    expect(uploadedAt({ source: 'default', icon: 'Bot' })).toBeNull();
    expect(uploadedAt(null)).toBeNull();
  });
});
