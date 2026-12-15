// 覆盖：设置页快捷键按键录入
import { describe, expect, it } from 'vitest';
import {
  mainKeyName,
  NEED_MODIFIER,
  recordKey,
  UNKNOWN_KEY,
  type RecordedKey,
} from './shortcut-recorder';

const key = (code: string, extra: Partial<RecordedKey> = {}): RecordedKey => ({
  key: code.replace(/^Key/u, '').toLowerCase(),
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...extra,
});

describe('快捷键按键录入', () => {
  it('Windows 上 Ctrl 写成 CommandOrControl，顺序固定为 Ctrl、Win、Alt、Shift', () => {
    expect(recordKey(key('Space', { key: ' ', ctrlKey: true, shiftKey: true }), 'other')).toEqual({
      kind: 'done',
      accelerator: 'CommandOrControl+Shift+Space',
    });
    expect(
      recordKey(
        key('KeyN', { altKey: true, shiftKey: true, ctrlKey: true, metaKey: true }),
        'other',
      ),
    ).toEqual({ kind: 'done', accelerator: 'CommandOrControl+Super+Alt+Shift+N' });
  });

  it('macOS 上 ⌘ 写 CommandOrControl，Control 照写', () => {
    expect(recordKey(key('KeyK', { metaKey: true, ctrlKey: true }), 'mac')).toEqual({
      kind: 'done',
      accelerator: 'CommandOrControl+Control+K',
    });
  });

  it('只按着修饰键还在等；单按 Esc 是不改了', () => {
    expect(recordKey(key('ShiftLeft', { key: 'Shift', shiftKey: true }), 'other')).toEqual({
      kind: 'pending',
    });
    expect(recordKey(key('ControlLeft', { key: 'Control', ctrlKey: true }), 'other')).toEqual({
      kind: 'pending',
    });
    expect(recordKey(key('Escape', { key: 'Escape' }), 'other')).toEqual({ kind: 'cancel' });
  });

  it('单按字母、只加 Shift 都不收：会挡住平时打字；F 键可以单按', () => {
    expect(recordKey(key('KeyA'), 'other')).toEqual({ kind: 'invalid', reason: NEED_MODIFIER });
    expect(recordKey(key('KeyA', { shiftKey: true }), 'other')).toEqual({
      kind: 'invalid',
      reason: NEED_MODIFIER,
    });
    expect(recordKey(key('F9', { key: 'F9' }), 'other')).toEqual({
      kind: 'done',
      accelerator: 'F9',
    });
  });

  it('按 code 认键，不受输入法和键盘布局影响；认不出的键给一句', () => {
    expect(mainKeyName('Digit7')).toBe('7');
    expect(mainKeyName('Numpad3')).toBe('num3');
    expect(mainKeyName('ArrowUp')).toBe('Up');
    expect(mainKeyName('Enter')).toBe('Return');
    expect(mainKeyName('Slash')).toBe('/');
    expect(mainKeyName('F24')).toBe('F24');
    expect(mainKeyName('F25')).toBeNull();
    expect(recordKey(key('IntlRo', { key: 'ろ', altKey: true }), 'other')).toEqual({
      kind: 'invalid',
      reason: UNKNOWN_KEY,
    });
  });
});
