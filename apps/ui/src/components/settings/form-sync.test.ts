import { describe, expect, it } from 'vitest';
import {
  externalChanges,
  recordEmitted,
  sameSettingValue,
  withExternalValues,
  type PendingEchoes,
} from './form-sync';

describe('设置表单跟上别处改的值', () => {
  it('外观面板把界面缩放改成 150：开着的设置页表单跟着变，别的项不动', () => {
    const pending: PendingEchoes = new Map();
    const before = { 'reading.fontSize': 100, theme: 'system' };
    const after = { 'reading.fontSize': 150, theme: 'system' };
    expect(externalChanges(before, after, pending)).toEqual({ 'reading.fontSize': 150 });
    const form = {
      reading: { 'reading.fontSize': 100, 'reading.lineHeight': 160 },
      appearance: { theme: 'system' },
    };
    const next = withExternalValues(form, { 'reading.fontSize': 150 });
    expect(next).toEqual({
      reading: { 'reading.fontSize': 150, 'reading.lineHeight': 160 },
      appearance: { theme: 'system' },
    });
    // 没变的那组原样留着内容，交回的是新的一份，不改原来那份。
    expect(form.reading['reading.fontSize']).toBe(100);
  });

  it('表单自己改的值推回来是回声：不往表单里写，回声到了清掉记录，之后别处再改照样写进来', () => {
    const pending: PendingEchoes = new Map();
    recordEmitted(pending, { 'notify.sound': true }, { 'notify.sound': false });
    expect(pending.get('notify.sound')).toBe(false);
    expect(externalChanges({ 'notify.sound': true }, { 'notify.sound': false }, pending)).toEqual(
      {},
    );
    expect(pending.has('notify.sound')).toBe(false);
    expect(externalChanges({ 'notify.sound': false }, { 'notify.sound': true }, pending)).toEqual({
      'notify.sound': true,
    });
  });

  it('打字时推回来的中间值不写：以手上正在改的为准，最后那次回声到了才放开', () => {
    const pending: PendingEchoes = new Map();
    recordEmitted(pending, { 'update.source': '' }, { 'update.source': 'a' });
    recordEmitted(pending, { 'update.source': 'a' }, { 'update.source': 'ab' });
    recordEmitted(pending, { 'update.source': 'ab' }, { 'update.source': 'abc' });
    expect(externalChanges({ 'update.source': '' }, { 'update.source': 'a' }, pending)).toEqual({});
    expect(externalChanges({ 'update.source': 'a' }, { 'update.source': 'ab' }, pending)).toEqual(
      {},
    );
    expect(externalChanges({ 'update.source': 'ab' }, { 'update.source': 'abc' }, pending)).toEqual(
      {},
    );
    expect(pending.size).toBe(0);
  });

  it('推送合并成一次、值和原来一样时，回声也算到了，不会一直挡着这一项', () => {
    const pending: PendingEchoes = new Map();
    recordEmitted(pending, { 'reading.fontSize': 100 }, { 'reading.fontSize': 110 });
    recordEmitted(pending, { 'reading.fontSize': 110 }, { 'reading.fontSize': 100 });
    expect(
      externalChanges(
        { 'reading.fontSize': 100, theme: 'light' },
        { 'reading.fontSize': 100, theme: 'dark' },
        pending,
      ),
    ).toEqual({ theme: 'dark' });
    expect(pending.size).toBe(0);
    expect(
      externalChanges({ 'reading.fontSize': 100 }, { 'reading.fontSize': 125 }, pending),
    ).toEqual({ 'reading.fontSize': 125 });
  });

  it('只记表单这次真改了的项：整份交出去时没动的项不记，别处改它照样写进来', () => {
    const pending: PendingEchoes = new Map();
    recordEmitted(
      pending,
      { theme: 'system', 'reading.fontSize': 100 },
      { theme: 'dark', 'reading.fontSize': 100 },
    );
    expect([...pending.keys()]).toEqual(['theme']);
    expect(
      externalChanges({ 'reading.fontSize': 100 }, { 'reading.fontSize': 150 }, pending),
    ).toEqual({ 'reading.fontSize': 150 });
  });

  it('数组和对象按内容比；表单里本来就是这个值时交回原来那份，不白白重画', () => {
    expect(sameSettingValue(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(sameSettingValue(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(sameSettingValue({ a: 1 }, { a: 1 })).toBe(true);
    expect(sameSettingValue({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameSettingValue([], {})).toBe(false);
    const form = { plugins: { 'plugins.disabled': ['canvas'] } };
    expect(withExternalValues(form, { 'plugins.disabled': ['canvas'] })).toBe(form);
    expect(withExternalValues(form, { 'not.in.form': 1 })).toBe(form);
  });
});
