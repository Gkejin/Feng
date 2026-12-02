import { describe, expect, it } from 'vitest';
import { activityState, applyActivityEvent } from './activity-store';

// 单测跑在 node 环境里，钩子拿不到客户端快照（服务端渲染读的是初始值），
// 所以照界面同一条路读 store：useMemberEnv 取的就是 state.env 这一份。
const LONG_CWD = 'D:/repo/open-source/feng/apps/ui/src/components';

describe('右栏环境：群状态里的 env', () => {
  it('收到带 env 的 groups/state 后，每个成员都有四项', () => {
    applyActivityEvent('groups/state', {
      state: {
        env: {
          'claude-code': {
            sessionId: 's-1',
            cwd: LONG_CWD,
            model: 'opus',
            permissionMode: 'acceptEdits',
            at: 100,
          },
          'fake-member': {
            sessionId: 's-2',
            cwd: 'C:\\work',
            model: 'sonnet',
            permissionMode: 'plan',
            at: 200,
          },
        },
      },
    });

    const env = activityState().env;
    expect(Object.keys(env).sort()).toEqual(['claude-code', 'fake-member']);
    expect(env['claude-code']).toEqual({
      sessionId: 's-1',
      cwd: LONG_CWD,
      model: 'opus',
      permissionMode: 'acceptEdits',
      at: 100,
    });
    expect(env['fake-member']).toEqual({
      sessionId: 's-2',
      cwd: 'C:\\work',
      model: 'sonnet',
      permissionMode: 'plan',
      at: 200,
    });
  });

  it('缺的字段读成空串，时刻缺了读成 0，不编默认值', () => {
    applyActivityEvent('groups/state', {
      state: { env: { 'fake-member': { cwd: 'C:\\work' } } },
    });

    expect(activityState().env['fake-member']).toEqual({
      sessionId: '',
      cwd: 'C:\\work',
      model: '',
      permissionMode: '',
      at: 0,
    });
  });

  it('后来的群状态没带 env 就清空，不留上一个成员的旧目录', () => {
    applyActivityEvent('groups/state', {
      state: { env: { 'fake-member': { sessionId: 's-2', cwd: 'C:\\work' } } },
    });
    expect(Object.keys(activityState().env)).toEqual(['fake-member']);

    applyActivityEvent('groups/state', { state: { env: {} } });
    expect(activityState().env).toEqual({});
  });
});
