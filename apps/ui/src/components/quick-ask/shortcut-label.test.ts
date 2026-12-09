import { describe, expect, it } from 'vitest';
import { shortcutLabel } from './shortcut-label';

describe('快捷键显示用的键名', () => {
  it('Windows 下 CommandOrControl+Shift+Space 显示 Ctrl + Shift + Space', () => {
    expect(shortcutLabel('CommandOrControl+Shift+Space', 'other')).toBe('Ctrl + Shift + Space');
    expect(shortcutLabel('CmdOrCtrl+Alt+k', 'other')).toBe('Ctrl + Alt + K');
  });

  it('macOS 显示 ⌘ + Shift + Space', () => {
    expect(shortcutLabel('CommandOrControl+Shift+Space', 'mac')).toBe('⌘ + Shift + Space');
    expect(shortcutLabel('CmdOrCtrl+Alt+Return', 'mac')).toBe('⌘ + Option + Return');
  });
});
