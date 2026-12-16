import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostStatus } from '@feng/contracts';
import {
  dismissDbRestore,
  formatConfigTime,
  formatSwitchTime,
  isSafeModeLayout,
  loadDismissedRestore,
  openFileFailureText,
  readDismissedRestoreAt,
  saveDismissedRestore,
  shouldShowDbRestore,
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
    expect(view?.reason).toBe('只开了主会话、体检和设置，别的插件这次没加载。原因：按安全模式启动');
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

describe('「知道了」记进设置，重开风同一次恢复不再弹', () => {
  const KEY = 'recovery.dismissedRestoreAt';
  const restored = (at: number): HostStatus =>
    host({ storeRecovery: { restoredFrom: 'D:/数据/备份/r.db', at } });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('设置里取点过的那次恢复时刻：没有、不是正的有限数都算没点过', () => {
    expect(readDismissedRestoreAt({})).toBe(0);
    expect(readDismissedRestoreAt({ [KEY]: 0 })).toBe(0);
    expect(readDismissedRestoreAt({ [KEY]: -5 })).toBe(0);
    expect(readDismissedRestoreAt({ [KEY]: '123' })).toBe(0);
    expect(readDismissedRestoreAt({ [KEY]: Number.POSITIVE_INFINITY })).toBe(0);
    expect(readDismissedRestoreAt({ [KEY]: 123 })).toBe(123);
  });

  it('要不要出：同一个时刻不出、新的照出；设置还没读回来先不出；设置里的 0 不挡时刻为 0 的那次', () => {
    const idle = { thisRun: null, saved: 0, loading: false };
    expect(shouldShowDbRestore(100, idle)).toBe(true);
    expect(shouldShowDbRestore(0, idle)).toBe(true);
    expect(shouldShowDbRestore(100, { ...idle, saved: 100 })).toBe(false);
    expect(shouldShowDbRestore(101, { ...idle, saved: 100 })).toBe(true);
    expect(shouldShowDbRestore(100, { ...idle, thisRun: 100 })).toBe(false);
    expect(shouldShowDbRestore(100, { ...idle, loading: true })).toBe(false);
    // 恢复时刻非法时点了「知道了」也要收得起来。
    expect(shouldShowDbRestore(Number.NaN, { ...idle, thisRun: Number.NaN })).toBe(false);
  });

  it('重开风：设置里记着同一个恢复时刻就不弹，真的又恢复过（时刻不同）照弹', async () => {
    const at = 24680;
    await loadDismissedRestore({
      getSettings: () => Promise.resolve({ values: { [KEY]: at } }),
    });
    expect(toDbRestoreView(restored(at))).toBeNull();
    expect(toDbRestoreView(restored(at + 1))?.kind).toBe('db-restored');
  });

  it('设置读回来之前那条先不出；读不出就照弹，不往外抛', async () => {
    let fail: (error: Error) => void = () => undefined;
    const pending = loadDismissedRestore({
      getSettings: () =>
        new Promise((_resolve, reject: (error: Error) => void) => {
          fail = reject;
        }),
    });
    expect(toDbRestoreView(restored(11223))).toBeNull();
    fail(new Error('基座还没连上'));
    await expect(pending).resolves.toBeUndefined();
    expect(toDbRestoreView(restored(11223))?.kind).toBe('db-restored');
  });

  it('读设置一直不回：等到上限照弹，晚到的结果照样记上', async () => {
    vi.useFakeTimers();
    let answer: (view: { values: Record<string, unknown> }) => void = () => undefined;
    const pending = loadDismissedRestore(
      {
        getSettings: () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      },
      100,
    );
    expect(toDbRestoreView(restored(33445))).toBeNull();
    vi.advanceTimersByTime(100);
    expect(toDbRestoreView(restored(33445))?.kind).toBe('db-restored');
    answer({ values: { [KEY]: 33445 } });
    await pending;
    expect(toDbRestoreView(restored(33445))).toBeNull();
  });

  it('设置推来新值跟着变：别处写进去的时刻也不再弹', async () => {
    let push: (view: { values: Record<string, unknown> }) => void = () => undefined;
    await loadDismissedRestore({
      getSettings: () => Promise.resolve({ values: {} }),
      onSettingsChange: (callback) => {
        push = callback;
        return () => undefined;
      },
    });
    expect(toDbRestoreView(restored(55667))?.kind).toBe('db-restored');
    push({ values: { [KEY]: 55667 } });
    expect(toDbRestoreView(restored(55667))).toBeNull();
  });

  it('写设置：写成回 true；被拒、抛错、没有口子、时刻非法都回 false，不往外抛', async () => {
    const patch = vi.fn((values: Record<string, unknown>) =>
      Promise.resolve({ applied: Object.keys(values), rejected: [] }),
    );
    await expect(saveDismissedRestore(555, patch)).resolves.toBe(true);
    expect(patch).toHaveBeenCalledWith({ [KEY]: 555 });
    await expect(
      saveDismissedRestore(555, () =>
        Promise.resolve({ applied: [], rejected: [{ key: KEY, ok: false, reason: '不认这一项' }] }),
      ),
    ).resolves.toBe(false);
    await expect(
      saveDismissedRestore(555, () => Promise.reject(new Error('写盘失败'))),
    ).resolves.toBe(false);
    await expect(saveDismissedRestore(555, undefined)).resolves.toBe(false);
    await expect(saveDismissedRestore(Number.NaN, patch)).resolves.toBe(false);
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it('点「知道了」写进设置；写失败这次窗口里照样收起，不报错', async () => {
    const at = 77889;
    const patchSettings = vi.fn(() => Promise.reject(new Error('写盘失败')));
    vi.stubGlobal('window', { fengApp: { patchSettings } });
    expect(toDbRestoreView(restored(at))?.kind).toBe('db-restored');
    expect(() => dismissDbRestore(at)).not.toThrow();
    expect(patchSettings).toHaveBeenCalledWith({ [KEY]: at });
    await Promise.resolve();
    expect(toDbRestoreView(restored(at))).toBeNull();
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
