/**
 * 群聊时间线末尾的任务状态条：挑哪几件、每种状态写什么、拆成几件时怎么合、点了发什么焦点。
 * 这些字就是群里看到的话，改一个字都要在这里有对应的一例。
 */
import { describe, expect, it } from 'vitest';
import { parseCenterTaskList, type CenterEventItem } from './session';
import {
  focusTargetOf,
  groupText,
  progressItems,
  rowText,
  sessionTasks,
  shownTasks,
} from './TaskProgress';

const MINUTE = 60_000;
const NOW = new Date(2026, 11, 7, 13, 0).getTime();
const nameOf = (id: string): string => (id === 'feng' ? '小风' : id === '' ? '未知成员' : id);

function tasks(...records: Record<string, unknown>[]) {
  return parseCenterTaskList(
    records.map((record, index) => ({
      title: `任务${String(index + 1)}`,
      sourceConversationId: 'g1',
      createdAt: index + 1,
      ...record,
    })),
  );
}

describe('挑本群这段对话交代的件', () => {
  it('只挑来源对话号等于当前对话的；别群、来源为空、已取消、只当分组的上级都不出', () => {
    const list = tasks(
      { id: 'a' },
      { id: 'b', sourceConversationId: 'g2' },
      { id: 'c', sourceConversationId: '' },
      { id: 'd', status: 'cancelled' },
      { id: 'e', container: true },
    );
    expect(sessionTasks(list, 'g1').map((task) => task.id)).toEqual(['a']);
  });

  it('当前没有对话时一件都不出；老存档没有来源字段的读出来是空串，哪个群都不出', () => {
    expect(sessionTasks(tasks({ id: 'a' }), '')).toEqual([]);
    const old = parseCenterTaskList([{ id: 'x', title: '老件' }]);
    expect(old[0]?.sourceConversationId).toBe('');
    expect(sessionTasks(old, '')).toEqual([]);
  });
});

describe('每种状态一行写什么', () => {
  it('排队中：淡字「排队中，等派给成员」', () => {
    const [task] = tasks({ id: 'a', title: '修登录' });
    expect(rowText(task!, NOW, nameOf)).toEqual({
      text: '《修登录》排队中，等派给成员',
      sub: '',
      warn: false,
      faint: true,
    });
  });

  it('进行中：谁 · 在做《标题》· 做了多久；有进展句时第二行写「最新：…」', () => {
    const [task] = tasks({
      id: 'a',
      title: '修登录',
      status: 'claimed',
      claim: { memberId: 'feng', claimedAt: NOW - 12 * MINUTE },
      progress: { text: '在改登录页', at: NOW - MINUTE },
    });
    expect(rowText(task!, NOW, nameOf)).toEqual({
      text: '小风 · 在做《修登录》· 12 分钟',
      sub: '最新：在改登录页',
      warn: false,
      faint: false,
    });
  });

  it('待验收：谁 · 已交回《标题》· 改了几个文件', () => {
    const [task] = tasks({
      id: 'a',
      title: '修登录',
      status: 'submitted',
      lastMemberId: 'feng',
      submission: { changedFiles: ['a.ts', 'b.ts', 'c.ts'], at: NOW },
    });
    expect(rowText(task!, NOW, nameOf).text).toBe('小风 · 已交回《修登录》· 改了 3 个文件');
  });

  it('验收通过：谁 · 验收通过《标题》· 几点', () => {
    const [task] = tasks({
      id: 'a',
      title: '修登录',
      status: 'accepted',
      lastMemberId: 'feng',
      finishedAt: new Date(2026, 11, 7, 12, 40).getTime(),
    });
    expect(rowText(task!, NOW, nameOf).text).toBe('小风 · 验收通过《修登录》· 12:40');
  });

  it('卡住、待重排、失联换警示色，沿用任务中心的说法', () => {
    const [stuck, replan, lost] = tasks(
      { id: 'a', title: '修登录', status: 'stuck', stuckReason: '合不进去', lastMemberId: 'feng' },
      { id: 'b', title: '改文案', status: 'replan', lastMemberId: 'feng' },
      {
        id: 'c',
        title: '查日志',
        status: 'lost',
        lastMemberId: 'feng',
        updatedAt: NOW - 5 * MINUTE,
      },
    );
    expect(rowText(stuck!, NOW, nameOf)).toMatchObject({
      text: '卡住《修登录》：合不进去',
      warn: true,
    });
    expect(rowText(replan!, NOW, nameOf)).toMatchObject({
      text: '卡住《改文案》：小风没能做完，等主会话重新安排',
      warn: true,
    });
    expect(rowText(lost!, NOW, nameOf)).toMatchObject({
      text: '失联《查日志》：5 分钟没动静',
      warn: true,
    });
  });
});

describe('同一上级拆出的几件合成一条组条', () => {
  it('组条写上级标题和各状态件数；没有上级的逐条出，按交代先后排', () => {
    const list = tasks(
      { id: 'p', title: '改设置页', container: true },
      { id: 'c1', parentId: 'p', status: 'claimed', claim: { memberId: 'feng', claimedAt: NOW } },
      { id: 'c2', parentId: 'p', status: 'submitted' },
      { id: 'c3', parentId: 'p' },
      { id: 'solo', title: '单独一件' },
    );
    const items = progressItems(sessionTasks(list, 'g1'), list);
    expect(items.map((item) => item.id)).toEqual(['p', 'solo']);
    const group = items[0]!;
    expect(group.kind).toBe('group');
    expect(groupText(group.title, group.tasks)).toBe(
      '《改设置页》3 件：1 在做、1 已交回、1 排队中',
    );
  });

  it('上级下面只剩一件时不合，照单件出', () => {
    const list = tasks({ id: 'p', title: '上级', container: true }, { id: 'c1', parentId: 'p' });
    const items = progressItems(sessionTasks(list, 'g1'), list);
    expect(items.map((item) => [item.kind, item.id])).toEqual([['task', 'c1']]);
  });
});

describe('已通过的留到切走对话', () => {
  it('件从载荷里消失时，事件里报了通过的留着、写验收通过；报了取消或没报的不留', () => {
    const before = tasks(
      { id: 'a', title: '修登录', status: 'submitted', lastMemberId: 'feng' },
      { id: 'b', title: '改文案', status: 'submitted' },
    );
    let remembered = shownTasks(new Map(), before, []);
    const events: CenterEventItem[] = [
      { taskId: 'a', actor: '主会话', kind: 'accepted', text: '通过', at: NOW },
      { taskId: 'b', actor: '主会话', kind: 'cancelled', text: '不要了', at: NOW },
    ];
    remembered = shownTasks(remembered, [], events);
    expect([...remembered.values()].map((task) => [task.id, task.status, task.finishedAt])).toEqual(
      [['a', 'accepted', NOW]],
    );
    // 事件滚出最近 20 条以后也还在。
    remembered = shownTasks(remembered, [], []);
    expect([...remembered.keys()]).toEqual(['a']);
  });
});

describe('点状态条', () => {
  it('发「task:编号」焦点，任务中心收到后打开整页、展开那一件', () => {
    expect(focusTargetOf('t1591')).toBe('task:t1591');
  });
});
