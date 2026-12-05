import { describe, expect, it } from 'vitest';
import type { HostStatus } from '@feng/contracts';
import {
  formatConfigTime,
  formatSwitchTime,
  isSafeModeLayout,
  skippedSummary,
  toRecoveryView,
} from './recovery-state';

function host(overrides: Partial<HostStatus> = {}): HostStatus {
  return {
    pid: 1,
    version: 'test',
    connected: true,
    status: 'running',
    startMode: 'normal',
    skippedPlugins: [],
    startModeReason: '',
    lastGoodAt: '',
    startModeSwitch: null,
    startupFailure: null,
    ...overrides,
  };
}

describe('退档视图', () => {
  it('还没拿到宿主状态或处于正常档时不出横幅', () => {
    expect(toRecoveryView(null)).toBeNull();
    expect(toRecoveryView(host())).toBeNull();
  });

  it('只有安全模式才启用安全三栏', () => {
    expect(isSafeModeLayout(null)).toBe(false);
    expect(isSafeModeLayout(toRecoveryView(host({ startMode: 'last-good' })))).toBe(false);
    expect(isSafeModeLayout(toRecoveryView(host({ startMode: 'safe' })))).toBe(true);
  });

  it('上次可用配置按规格写完整句子和本地时间', () => {
    const view = toRecoveryView(
      host({
        startMode: 'last-good',
        lastGoodAt: new Date(2026, 10, 20, 14, 3).toISOString(),
        skippedPlugins: [
          { id: 'task-board', title: '任务看板' },
          { id: 'memory', title: '记忆' },
        ],
      }),
    );

    expect(view?.title).toBe('上次没启动起来');
    expect(view?.reason).toBe('这次用的是 11-20 14:03 那份能用的配置');
    expect(view?.skipped).toEqual([
      { id: 'task-board', title: '任务看板' },
      { id: 'memory', title: '记忆' },
    ]);
  });

  it('上次可用配置没有时间时不编造时间', () => {
    const view = toRecoveryView(host({ startMode: 'last-good' }));

    expect(view?.lastGoodAtText).toBe('');
    expect(view?.reason).toBe('这次用的是上次可用配置；原因：按上次可用配置启动');
  });

  it('安全模式说明只加载的插件，空原因按档位兜底', () => {
    const view = toRecoveryView(host({ startMode: 'safe' }));

    expect(view?.title).toBe('安全模式');
    expect(view?.reason).toBe('只开了管家、体检和设置，别的插件这次没加载。原因：按安全模式启动');
  });

  it('保留最近一次降档和启动失败事实', () => {
    const switched = { from: 'normal' as const, to: 'safe' as const, at: 1, failures: 3 };
    const startupFailure = { stage: '装插件' as const, message: 'boom', file: 'x.ts', line: 7 };
    const view = toRecoveryView(
      host({
        startMode: 'safe',
        startModeReason: '插件「x」不在安全模式名单里',
        startModeSwitch: switched,
        startupFailure,
      }),
    );

    expect(view?.reason).toContain('原因：插件「x」不在安全模式名单里');
    expect(view?.switchText).toBe('从正常档降到安全模式，连败 3 次');
    expect(view?.startupFailure).toEqual(startupFailure);
  });
});

describe('退档文案格式化', () => {
  it('跳过清单为空和非空各有文案', () => {
    expect(skippedSummary(0)).toBe('插件都启动了');
    expect(skippedSummary(3)).toBe('3 个，清单在下面');
  });

  it('降档时间补零并正确跨月', () => {
    expect(formatSwitchTime(new Date(2026, 0, 2, 3, 4).getTime())).toBe('01-02 03:04');
    expect(formatSwitchTime(new Date(2026, 11, 31, 23, 59).getTime())).toBe('12-31 23:59');
  });

  it('配置时间按本地时区显示，非法或空值返回空串', () => {
    expect(formatConfigTime(new Date(2026, 10, 20, 14, 3).toISOString())).toBe('11-20 14:03');
    expect(formatConfigTime('')).toBe('');
    expect(formatConfigTime('not-a-date')).toBe('');
  });
});
