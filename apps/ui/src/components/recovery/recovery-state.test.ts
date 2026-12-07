import { describe, expect, it } from 'vitest';
import type { HostStatus } from '@feng/contracts';
import {
  dismissDbRestore,
  formatConfigTime,
  formatSwitchTime,
  isSafeModeLayout,
  openFileFailureText,
  skippedSummary,
  toDbRestoreView,
  toRecoveryView,
  toRecoveryViews,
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
    storeRecovery: null,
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

describe('后台停下', () => {
  it('正常档但壳已停下：出横幅，写清停在哪一步、什么错', () => {
    const startupFailure = {
      stage: '装插件' as const,
      message: '插件「x」装载失败',
      file: 'plugins/x/index.mjs',
      line: 12,
    };
    const view = toRecoveryView(host({ status: 'stopped', startupFailure }));
    expect(view?.kind).toBe('stopped');
    expect(view?.title).toBe('风的后台停了');
    expect(view?.reason).toBe('连着重启了几次都没起来，停在「装插件」这一步：插件「x」装载失败');
    expect(view?.startupFailure).toEqual(startupFailure);
    expect(isSafeModeLayout(view)).toBe(false);
  });

  it('停下了却没有失败记录：不编原因', () => {
    expect(toRecoveryView(host({ status: 'stopped' }))?.reason).toBe(
      '连着重启了几次都没起来，这次没留下出错原因',
    );
  });

  it('正常档在跑或在重启时不出', () => {
    expect(toRecoveryView(host({ status: 'restarting' }))).toBeNull();
  });
});

describe('数据库从备份恢复', () => {
  it('正常档也可能出横幅：说明已换回备份、坏库留档', () => {
    const at = new Date(2026, 10, 20, 14, 3).getTime();
    const view = toDbRestoreView(
      host({ storeRecovery: { restoredFrom: 'D:/数据/备份/settings.db', at } }),
    );

    expect(view?.kind).toBe('db-restored');
    expect(view?.title).toBe('已从备份恢复');
    expect(view?.reason).toBe(
      '原数据损坏，已自动换回 11-20 14:03 那份备份；损坏的库已留档，没有删除',
    );
    expect(view?.skipped).toEqual([]);
    expect(view?.restoredAt).toBe(at);
  });

  it('恢复时刻非法时不编造时间', () => {
    const view = toDbRestoreView(
      host({ storeRecovery: { restoredFrom: 'D:/数据/备份/settings.db', at: Number.NaN } }),
    );

    expect(view?.kind).toBe('db-restored');
    expect(view?.reason).toBe('原数据损坏，已自动换回最新备份；损坏的库已留档，没有删除');
  });

  it('点了「知道了」收起横幅，同一次恢复不再弹', () => {
    const at = 987654321;
    const status = host({ storeRecovery: { restoredFrom: 'D:/数据/备份/a.db', at } });

    expect(toDbRestoreView(status)?.kind).toBe('db-restored');
    dismissDbRestore(at);
    expect(toDbRestoreView(status)).toBeNull();
    // 下一次真的又恢复过（时刻不同）照常提示。
    expect(
      toDbRestoreView(host({ storeRecovery: { restoredFrom: 'D:/数据/备份/b.db', at: at + 1 } }))
        ?.kind,
    ).toBe('db-restored');
  });

  it('同一次启动既从备份恢复又降到安全模式：两条都出，安全模式那条不被吞', () => {
    const status = host({
      startMode: 'safe',
      storeRecovery: { restoredFrom: 'D:/数据/备份/c.db', at: 13579 },
    });
    expect(toRecoveryViews(status).map((view) => view.kind)).toEqual(['db-restored', 'safe']);
    expect(isSafeModeLayout(toRecoveryView(status))).toBe(true);
    dismissDbRestore(13579);
    expect(toRecoveryViews(status).map((view) => view.kind)).toEqual(['safe']);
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

describe('打开出错文件没成', () => {
  it('叫人再点的按钮名跟眼前那个按钮一样：停下页叫「打开出错的文件」，详情里叫「打开这个文件」', () => {
    expect(openFileFailureText('打开出错的文件', '找不到这个文件或文件夹')).toBe(
      '没能打开这个文件：找不到这个文件或文件夹。再点一次「打开出错的文件」试试',
    );
    expect(openFileFailureText('打开这个文件', '没有权限打开它')).toBe(
      '没能打开这个文件：没有权限打开它。再点一次「打开这个文件」试试',
    );
  });
});
