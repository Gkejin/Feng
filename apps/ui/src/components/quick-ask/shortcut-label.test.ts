import { describe, expect, it } from 'vitest';
import {
  acceleratorFromKeyPress,
  shortcutKeys,
  shortcutLabel,
  type KeyPress,
} from './shortcut-label';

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

describe('快捷键拆成按键帽', () => {
  it('新旧写法都拆成一颗颗键', () => {
    expect(shortcutKeys('CommandOrControl+Shift+Space', 'other')).toEqual([
      'Ctrl',
      'Shift',
      'Space',
    ]);
    expect(shortcutKeys('Alt+Shift+N', 'other')).toEqual(['Alt', 'Shift', 'N']);
    expect(shortcutKeys('Ctrl+,', 'other')).toEqual(['Ctrl', ',']);
  });

  it('最后一键是加号的不被当成分隔符吃掉', () => {
    expect(shortcutKeys('Ctrl++', 'other')).toEqual(['Ctrl', '+']);
  });

  it('空串没有键', () => {
    expect(shortcutKeys('', 'other')).toEqual([]);
  });
});

const press = (over: Partial<KeyPress>): KeyPress => ({
  key: '',
  code: '',
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...over,
});

describe('按键录入换成原来的加速键写法', () => {
  it('Windows 上 Ctrl 存成 CommandOrControl，和默认值同一种写法', () => {
    expect(
      acceleratorFromKeyPress(
        press({ code: 'KeyL', key: 'L', ctrlKey: true, shiftKey: true }),
        'other',
      ),
    ).toEqual({ kind: 'done', accelerator: 'CommandOrControl+Shift+L' });
    expect(
      acceleratorFromKeyPress(
        press({ code: 'Space', key: ' ', ctrlKey: true, shiftKey: true }),
        'other',
      ),
    ).toEqual({ kind: 'done', accelerator: 'CommandOrControl+Shift+Space' });
  });

  it('macOS 上 ⌘ 存成 CommandOrControl，Control 单独存', () => {
    expect(
      acceleratorFromKeyPress(press({ code: 'KeyK', metaKey: true, ctrlKey: true }), 'mac'),
    ).toEqual({ kind: 'done', accelerator: 'CommandOrControl+Control+K' });
  });

  it('Alt+Shift+N 照旧写法存', () => {
    expect(
      acceleratorFromKeyPress(press({ code: 'KeyN', altKey: true, shiftKey: true }), 'other'),
    ).toEqual({ kind: 'done', accelerator: 'Alt+Shift+N' });
  });

  it('只按了修饰键先显示已按的，不存', () => {
    expect(acceleratorFromKeyPress(press({ code: 'ControlLeft', ctrlKey: true }), 'other')).toEqual(
      { kind: 'pending', accelerator: 'CommandOrControl' },
    );
  });

  it('没带 Ctrl、Alt 的字母键不收，免得把打字占掉；F 键可以单按', () => {
    expect(acceleratorFromKeyPress(press({ code: 'KeyA' }), 'other')).toEqual({ kind: 'invalid' });
    expect(acceleratorFromKeyPress(press({ code: 'KeyA', shiftKey: true }), 'other')).toEqual({
      kind: 'invalid',
    });
    expect(acceleratorFromKeyPress(press({ code: 'F8' }), 'other')).toEqual({
      kind: 'done',
      accelerator: 'F8',
    });
  });

  it('数字、方向键、小键盘换成 Electron 认的键名', () => {
    expect(acceleratorFromKeyPress(press({ code: 'Digit1', altKey: true }), 'other')).toEqual({
      kind: 'done',
      accelerator: 'Alt+1',
    });
    expect(acceleratorFromKeyPress(press({ code: 'ArrowUp', altKey: true }), 'other')).toEqual({
      kind: 'done',
      accelerator: 'Alt+Up',
    });
    expect(acceleratorFromKeyPress(press({ code: 'Numpad5', ctrlKey: true }), 'other')).toEqual({
      kind: 'done',
      accelerator: 'CommandOrControl+num5',
    });
  });

  it('录下来的再显示回去是按键帽上的字', () => {
    const recorded = acceleratorFromKeyPress(
      press({ code: 'KeyL', ctrlKey: true, shiftKey: true }),
      'other',
    );
    expect(recorded.kind === 'done' ? shortcutLabel(recorded.accelerator, 'other') : '').toBe(
      'Ctrl + Shift + L',
    );
  });
});
