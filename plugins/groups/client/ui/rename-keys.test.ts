import { describe, expect, it } from 'vitest';
import { renameKeyAction } from './rename-keys';

describe('左栏对话改名框的按键', () => {
  it('回车定下名字，输入法选字时的回车不算', () => {
    expect(renameKeyAction('Enter', false)).toBe('commit');
    expect(renameKeyAction('Enter', true)).toBeNull();
  });

  it('Esc 放弃，别的键不管', () => {
    expect(renameKeyAction('Escape', false)).toBe('cancel');
    expect(renameKeyAction('a', false)).toBeNull();
  });
});
