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

describe('压缩次数：群状态每次推全部历史，按记录编号去重', () => {
  const push = (ids: readonly string[]) =>
    applyActivityEvent('groups/state', {
      state: {
        usage: {
          context: ids.map((id, index) => ({ id, memberId: 'zip-member', at: 1000 + index })),
        },
      },
    });

  it('同一份记录推三遍还是两次，新记一条才加一', () => {
    push(['c-1', 'c-2']);
    push(['c-1', 'c-2']);
    push(['c-1', 'c-2']);
    expect(activityState().compacts['zip-member']).toBe(2);
    push(['c-1', 'c-2', 'c-3']);
    expect(activityState().compacts['zip-member']).toBe(3);
    expect(activityState().lastCompactAt['zip-member']).toBe(1002);
  });

  it('单独推来的压缩事件带同一编号，跟群状态里那条只算一次', () => {
    applyActivityEvent('context/compacted', { memberId: 'zip-two', compactionId: 'k-1', at: 5 });
    applyActivityEvent('groups/state', {
      state: { usage: { context: [{ id: 'k-1', memberId: 'zip-two', at: 5 }] } },
    });
    expect(activityState().compacts['zip-two']).toBe(1);
  });
});
