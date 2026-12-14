// 覆盖：随手记快捷键被占时顶部提示的文案
import { describe, expect, it } from 'vitest';
import { quickMemoShortcutNotice } from './useQuickMemoShortcut';

describe('随手记快捷键提示', () => {
  it('占上了或没设键时不提示', () => {
    expect(quickMemoShortcutNotice(null, 'other')).toBe('');
    expect(quickMemoShortcutNotice('', 'other')).toBe('');
  });

  it('被占时说清是哪个键、去哪儿换', () => {
    expect(quickMemoShortcutNotice('Alt+Shift+N', 'other')).toBe(
      '随手记快捷键 Alt + Shift + N 被别的软件占用了，到「设置 → 随手记」换一个',
    );
    expect(quickMemoShortcutNotice('Alt+Shift+N', 'mac')).toContain('Option + Shift + N');
  });
});
