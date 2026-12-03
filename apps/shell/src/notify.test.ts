import { describe, expect, it, vi } from 'vitest';
import {
  createNotifier,
  isWithinQuietHours,
  parseQuietHours,
  settingsFromValues,
  shouldNotify,
  type NotificationOptions,
  type NotifyContext,
  type NotifySettings,
} from './notify';

const BASE: NotifySettings = {
  mode: 'always',
  sound: true,
  quietHours: 'off',
  taskCompletion: true,
};

describe('通知判定', () => {
  it.each<[NotifySettings, NotifyContext, boolean]>([
    [BASE, { background: false, taskComplete: true, now: new Date('2026-11-19T10:00:00') }, true],
    [
      { ...BASE, mode: 'never' },
      { background: true, taskComplete: true, now: new Date('2026-11-19T10:00:00') },
      false,
    ],
    [
      { ...BASE, mode: 'background' },
      { background: false, taskComplete: true, now: new Date('2026-11-19T10:00:00') },
      false,
    ],
    [
      { ...BASE, mode: 'background' },
      { background: true, taskComplete: true, now: new Date('2026-11-19T10:00:00') },
      true,
    ],
    [
      { ...BASE, taskCompletion: false },
      { background: false, taskComplete: true, now: new Date('2026-11-19T10:00:00') },
      false,
    ],
    [
      { ...BASE, quietHours: '22:00-08:00' },
      { background: false, taskComplete: true, now: new Date('2026-11-19T23:30:00') },
      false,
    ],
    [
      { ...BASE, quietHours: '22:00-08:00' },
      { background: false, taskComplete: true, now: new Date('2026-11-19T07:30:00') },
      false,
    ],
    [
      { ...BASE, quietHours: '22:00-08:00' },
      { background: false, taskComplete: true, now: new Date('2026-11-19T12:00:00') },
      true,
    ],
  ])('设置 %j 与场景 %j 的结果是 %s', (settings, context, expected) => {
    expect(shouldNotify(settings, context)).toBe(expected);
  });
});

describe('免打扰时段', () => {
  it.each([
    ['off', null],
    ['22:00-08:00', { start: 22 * 60, end: 8 * 60 }],
    ['09:30-10:15', { start: 9 * 60 + 30, end: 10 * 60 + 15 }],
    ['', null],
    ['25:00-08:00', null],
    ['22:00', null],
    ['22:60-08:00', null],
  ])('解析 %s', (value, expected) => {
    expect(parseQuietHours(value)).toEqual(expected);
  });

  it('跨零点与同日时段都按本地时间判定，边界算进入免打扰', () => {
    expect(isWithinQuietHours(new Date('2026-11-19T22:00:00'), '22:00-08:00')).toBe(true);
    expect(isWithinQuietHours(new Date('2026-11-19T07:59:00'), '22:00-08:00')).toBe(true);
    expect(isWithinQuietHours(new Date('2026-11-19T08:00:00'), '22:00-08:00')).toBe(false);
    expect(isWithinQuietHours(new Date('2026-11-19T11:00:00'), '10:00-12:00')).toBe(true);
    expect(isWithinQuietHours(new Date('2026-11-19T13:00:00'), '10:00-12:00')).toBe(false);
    expect(isWithinQuietHours(new Date('2026-11-19T13:00:00'), 'bad')).toBe(false);
  });
});

describe('注入假 Notification 的构造参数映射', () => {
  it('总是档且关声音时 silent 为真', () => {
    const shown: NotificationOptions[] = [];
    const notifier = createNotifier((options) => ({
      show() {
        shown.push(options);
      },
    }));
    notifier.updateSettings({ 'notify.mode': 'always', 'notify.sound': false });
    expect(notifier.notify({ title: '任务完成', body: '示例任务已完成', taskComplete: true })).toBe(
      true,
    );
    expect(shown).toEqual([{ title: '任务完成', body: '示例任务已完成', silent: true }]);
  });

  it('从不档不构造通知', () => {
    const factory = vi.fn(() => ({ show: () => undefined }));
    const notifier = createNotifier(factory);
    notifier.updateSettings({ 'notify.mode': 'never' });
    expect(notifier.notify({ title: 'x', body: 'y', taskComplete: true })).toBe(false);
    expect(factory).not.toHaveBeenCalled();
  });
});

describe('设置视图映射', () => {
  it('缺省值安全，坏值退回默认', () => {
    expect(settingsFromValues({})).toEqual(BASE);
    expect(
      settingsFromValues({
        'notify.mode': 'never',
        'notify.sound': false,
        'notify.quietHours': '23:00-07:00',
        'notify.taskCompletion': false,
      }),
    ).toEqual({
      mode: 'never',
      sound: false,
      quietHours: '23:00-07:00',
      taskCompletion: false,
    });
    expect(settingsFromValues({ 'notify.mode': 1, 'notify.quietHours': 'bad' })).toEqual(BASE);
  });
});

describe('去重与静音', () => {
  it('10 秒内同一条只弹一次', () => {
    const shown: NotificationOptions[] = [];
    let fakeNow = new Date('2026-11-19T10:00:00');
    const notifier = createNotifier(
      (options) => ({
        show() {
          shown.push(options);
        },
      }),
      BASE,
      () => fakeNow,
    );
    expect(notifier.notify({ title: '成员出错了', body: '示例成员已离线', taskComplete: false })).toBe(
      true,
    );
    fakeNow = new Date('2026-11-19T10:00:05');
    expect(notifier.notify({ title: '成员出错了', body: '示例成员已离线', taskComplete: false })).toBe(
      false,
    );
    fakeNow = new Date('2026-11-19T10:00:09.999');
    expect(notifier.notify({ title: '成员出错了', body: '示例成员已离线', taskComplete: false })).toBe(
      false,
    );
    expect(shown).toHaveLength(1);
  });

  it('10 秒后再弹同一指纹', () => {
    const shown: NotificationOptions[] = [];
    let fakeNow = new Date('2026-11-19T10:00:00');
    const notifier = createNotifier(
      (options) => ({
        show() {
          shown.push(options);
        },
      }),
      BASE,
      () => fakeNow,
    );
    notifier.notify({ title: '成员出错了', body: '示例成员已离线', taskComplete: false });
    fakeNow = new Date('2026-11-19T10:00:10');
    expect(notifier.notify({ title: '成员出错了', body: '示例成员已离线', taskComplete: false })).toBe(
      true,
    );
    expect(shown).toHaveLength(2);
    expect(shown[1]).toEqual({ title: '成员出错了', body: '示例成员已离线', silent: false });
  });

  it('静音时不弹', () => {
    const shown: NotificationOptions[] = [];
    const notifier = createNotifier((options) => ({
      show() {
        shown.push(options);
      },
    }));
    notifier.setQuiet(true);
    expect(notifier.notify({ title: '成员出错了', body: '示例成员已离线', taskComplete: false })).toBe(
      false,
    );
    expect(shown).toHaveLength(0);
  });
});
