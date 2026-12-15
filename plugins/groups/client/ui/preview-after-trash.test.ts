import { describe, expect, it } from 'vitest';
import { currentSessionId, EMPTY_WORKSPACE, shownSessionId, type WorkspaceData } from '@host';
import { parseSession } from './parse';

const group = { id: 'g-butler', name: '管家', members: [], roles: [], createdAt: 1 };

function data(sessions: WorkspaceData['sessions']): WorkspaceData {
  return { ...EMPTY_WORKSPACE, ready: true, groups: [group], activeGroupId: 'g-butler', sessions };
}

describe('小组预览跟剩下的对话走（真机复测第 6 条）', () => {
  it('最近一条对话删进「最近删除」后，当前对话落到剩下的里最新那条', () => {
    const sessions = [
      { id: 's-old', groupId: 'g-butler', title: '旧的', archived: false, updatedAt: 10 },
      {
        id: 's-new',
        groupId: 'g-butler',
        title: '刚删的',
        archived: false,
        updatedAt: 20,
        deletedAt: 30,
      },
    ];
    expect(currentSessionId(data(sessions), 'g-butler')).toBe('s-old');
  });

  it('全删光了就没有当前对话，预览说「还没说过话」', () => {
    const sessions = [
      {
        id: 's-new',
        groupId: 'g-butler',
        title: '刚删的',
        archived: false,
        updatedAt: 20,
        deletedAt: 30,
      },
    ];
    expect(currentSessionId(data(sessions), 'g-butler')).toBe('');
  });
});

describe('重启风后默认打开哪条（真机复测第 8 条）', () => {
  it('没点开过哪条时跟随小组最新的：跳过删进「最近删除」的，打开剩下最新的', () => {
    const sessions = [
      { id: 's-old', groupId: 'g-butler', title: '旧的', archived: false, updatedAt: 10 },
      {
        id: 's-del',
        groupId: 'g-butler',
        title: '删了',
        archived: false,
        updatedAt: 20,
        deletedAt: 30,
      },
    ];
    // 刚启动：activeSessionId 为空，中栏跟随小组最近那条。
    expect(shownSessionId({ ...data(sessions), activeSessionId: '' })).toBe('s-old');
  });
});

describe('对话带着建对话的时刻（真机复测第 2 条：执行条用时起点）', () => {
  it('后端给了 createdAt 就留着，没给不带这项', () => {
    expect(parseSession({ id: 's', createdAt: 1234, updatedAt: 2000 })?.createdAt).toBe(1234);
    expect(parseSession({ id: 's', updatedAt: 2000 })).not.toHaveProperty('createdAt');
  });
});
