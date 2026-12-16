import { describe, expect, it } from 'vitest';
import { isSaveShortcut } from './save-keys';

const key = (over: Partial<Parameters<typeof isSaveShortcut>[0]>) => ({
  key: 's',
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...over,
});

describe('便签 Ctrl+S 保存（走查 84）', () => {
  it('Ctrl+S 和 ⌘S 都算，大小写都认', () => {
    expect(isSaveShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isSaveShortcut(key({ metaKey: true }))).toBe(true);
    expect(isSaveShortcut(key({ ctrlKey: true, key: 'S' }))).toBe(true);
  });

  it('光按 S、带 Shift 或 Alt、输入法拼字中都不算', () => {
    expect(isSaveShortcut(key({}))).toBe(false);
    expect(isSaveShortcut(key({ ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isSaveShortcut(key({ ctrlKey: true, altKey: true }))).toBe(false);
    expect(isSaveShortcut(key({ ctrlKey: true, nativeEvent: { isComposing: true } }))).toBe(false);
    expect(isSaveShortcut(key({ ctrlKey: true, key: 'a' }))).toBe(false);
  });
});
