import { describe, expect, it } from 'vitest';
import { buildHostStatus } from './host-status';
import type { DaemonState } from './daemon';

describe('buildHostStatus', () => {
  it('只暴露 pid、版本号、连接态和守护状态，不含口令', () => {
    const state: DaemonState = {
      pid: 123,
      handshake: { version: '0.1.0', port: 52134, token: 'secret-token' },
      status: 'running',
    };
    const status = buildHostStatus(state, true);
    expect(status).toEqual({
      pid: 123,
      version: '0.1.0',
      connected: true,
      status: 'running',
      startMode: 'normal',
      skippedPlugins: [],
      startModeReason: '',
      lastGoodAt: '',
      startModeSwitch: null,
      startupFailure: null,
      storeRecovery: null,
    });
    expect(Object.keys(status)).toEqual([
      'pid',
      'version',
      'connected',
      'status',
      'startMode',
      'skippedPlugins',
      'startModeReason',
      'lastGoodAt',
      'startModeSwitch',
      'startupFailure',
      'storeRecovery',
    ]);
    expect(JSON.stringify(status)).not.toContain('secret-token');
  });

  it('握手未到时版本号为空串、状态照抄', () => {
    expect(buildHostStatus({ pid: null, handshake: null, status: 'stopped' }, false)).toEqual({
      pid: 0,
      version: '',
      connected: false,
      status: 'stopped',
      startMode: 'normal',
      skippedPlugins: [],
      startModeReason: '',
      lastGoodAt: '',
      startModeSwitch: null,
      startupFailure: null,
      storeRecovery: null,
    });
  });

  it('从备份恢复过就透传路径与时刻，老基座不带时为 null', () => {
    const storeRecovery = {
      restoredFrom: 'D:/数据/设置/备份/settings-2026-12-04T10-00-00-123Z.db',
      at: 17,
    };
    const state: DaemonState = {
      pid: 123,
      handshake: {
        version: '0.1.0',
        port: 52134,
        token: 'secret-token',
        storeRecovery,
      },
      status: 'running',
    };
    expect(buildHostStatus(state, true).storeRecovery).toEqual(storeRecovery);

    const oldBase: DaemonState = {
      pid: 123,
      handshake: { version: '0.1.0', port: 52134, token: 'secret-token' },
      status: 'running',
    };
    expect(buildHostStatus(oldBase, true).storeRecovery).toBeNull();
  });

  it('跳过清单连中文名一起交给界面', () => {
    const state: DaemonState = {
      pid: 123,
      handshake: {
        version: '0.1.0',
        port: 52134,
        token: 'secret-token',
        startMode: 'safe',
        skippedPlugins: [{ id: 'task-board', title: '任务看板' }],
      },
      status: 'running',
    };

    expect(buildHostStatus(state, true).skippedPlugins).toEqual([
      { id: 'task-board', title: '任务看板' },
    ]);
  });

  it('第三参把阶段失败如实带出，默认兜底为 null', () => {
    const failure = {
      stage: '装插件' as const,
      message: '插件清单读坏了',
      file: 'apps/base/src/main.ts',
      line: 221,
    };
    const state: DaemonState = {
      pid: 123,
      handshake: { version: '0.1.0', port: 52134, token: 'secret-token' },
      status: 'running',
    };

    expect(buildHostStatus(state, true, { startupFailure: failure }).startupFailure).toEqual(
      failure,
    );
    expect(buildHostStatus(state, true, {}).startupFailure).toBeNull();
  });

  it('重启中、已停止或缺少 pid/握手时，即使底层传入 true 也报未连接', () => {
    const handshake = { version: '0.1.0', port: 52134, token: 'secret-token' };
    expect(buildHostStatus({ pid: null, handshake, status: 'restarting' }, true).connected).toBe(
      false,
    );
    expect(buildHostStatus({ pid: 123, handshake, status: 'restarting' }, true).connected).toBe(
      false,
    );
    expect(buildHostStatus({ pid: 123, handshake, status: 'stopped' }, true).connected).toBe(false);
    expect(buildHostStatus({ pid: null, handshake: null, status: 'running' }, true).connected).toBe(
      false,
    );
  });
});
