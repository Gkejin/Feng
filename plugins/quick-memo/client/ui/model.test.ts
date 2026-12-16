import { describe, expect, it } from 'vitest';
import type { MemoEntry } from './api';
import {
  bulkActionsOf,
  emptyText,
  keepVisible,
  mergeNewestFirst,
  needTrashBeforePurge,
  previewOf,
  PREVIEW_MAX_CHARS,
  projectOptions,
  removedText,
  rowStatusAction,
  selectedInOrder,
  sourceText,
  STATUS_LABELS,
  STATUS_TABS,
  statusesOfTab,
  tabCount,
  timeText,
  toggled,
  toggledAll,
} from './model';

function entry(id: string, fields: Partial<MemoEntry> = {}): MemoEntry {
  return {
    id,
    text: `正文 ${id}`,
    createdAt: 1,
    updatedAt: 1,
    status: 'pending',
    project: '',
    source: null,
    attachments: [],
    ...fields,
  };
}

describe('随手记整页的纯函数', () => {
  it('时间：今天、昨天只写钟点，今年写月日，往年带年份；数字两边留空格', () => {
    const now = new Date(2026, 11, 13, 18, 0).getTime();
    expect(timeText(new Date(2026, 11, 13, 9, 5).getTime(), now)).toBe('今天 09:05');
    expect(timeText(new Date(2026, 11, 12, 23, 59).getTime(), now)).toBe('昨天 23:59');
    expect(timeText(new Date(2026, 2, 1, 8, 0).getTime(), now)).toBe('3 月 1 日 08:00');
    expect(timeText(new Date(2025, 0, 2, 8, 0).getTime(), now)).toBe('2025 年 1 月 2 日');
    expect(timeText(0, now)).toBe('');
  });

  it('来源一行：程序名在前，缺哪样省哪样', () => {
    expect(sourceText(entry('a', { source: { app: '浏览器', title: '某网页' } }))).toBe(
      '浏览器 · 某网页',
    );
    expect(sourceText(entry('a', { source: { app: '', title: '只有标题' } }))).toBe('只有标题');
    expect(sourceText(entry('a'))).toBe('');
  });

  it('勾选：单条增减、全选再点全取消、刷新后只留还在的', () => {
    const list = [entry('a'), entry('b'), entry('c')];
    let selected = toggled(new Set(), 'b');
    selected = toggled(selected, 'a');
    expect(selectedInOrder(list, selected)).toEqual(['a', 'b']);
    expect(toggled(selected, 'a').has('a')).toBe(false);
    expect([...toggledAll(selected, list)].sort()).toEqual(['a', 'b', 'c']);
    expect(toggledAll(new Set(['a', 'b', 'c']), list).size).toBe(0);
    expect([...keepVisible(new Set(['a', 'z']), list)]).toEqual(['a']);
  });

  it('批量操作：删除先归档，彻底删除只在归档里做', () => {
    expect(bulkActionsOf('pending')).toEqual(['summary', 'task', 'archive']);
    expect(bulkActionsOf('archived')).toEqual(['summary', 'task', 'restore', 'purge']);
    expect(bulkActionsOf('trashed')).toEqual(bulkActionsOf('archived'));
  });

  it('单条行尾操作按状态换：归档里的两种都放回待处理', () => {
    expect(rowStatusAction('pending')).toEqual({ label: '归档', to: 'archived' });
    expect(rowStatusAction('archived')).toEqual({ label: '放回待处理', to: 'pending' });
    expect(rowStatusAction('dispatched').to).toBe('pending');
    expect(rowStatusAction('trashed')).toEqual({ label: '放回待处理', to: 'pending' });
  });

  it('「已归档」和「回收站」界面上只叫「归档」，旧数据两种都列在归档页签', () => {
    expect(STATUS_TABS).toEqual(['pending', 'dispatched', 'archived']);
    expect(STATUS_LABELS.archived).toBe('归档');
    expect(STATUS_LABELS.trashed).toBe('归档');
    expect(statusesOfTab('archived')).toEqual(['archived', 'trashed']);
    expect(statusesOfTab('pending')).toEqual(['pending']);
    const counts = { pending: 1, dispatched: 2, archived: 3, trashed: 4 };
    expect(tabCount('archived', counts)).toBe(7);
    expect(tabCount('dispatched', counts)).toBe(2);
  });

  it('两种状态的清单并成一份：新记的在前，同一条只留一份', () => {
    const older = entry('a', { createdAt: 1, status: 'archived' });
    const newer = entry('b', { createdAt: 5, status: 'trashed' });
    expect(mergeNewestFirst([[older], [newer, older]]).map((item) => item.id)).toEqual(['b', 'a']);
  });

  it('彻底删除前：归档里以前点「归档」的先挪进 trashed，后端只删 trashed 的', () => {
    const list = [
      entry('a', { status: 'archived' }),
      entry('b', { status: 'trashed' }),
      entry('c', { status: 'pending' }),
    ];
    expect(needTrashBeforePurge(list, ['a', 'b'])).toEqual(['a']);
    expect(needTrashBeforePurge(list, ['b'])).toEqual([]);
  });

  it('项目候选：登记的在前、历史在后，去重；没有项目工作台只剩历史', () => {
    expect(
      projectOptions({
        registry: ['风', '笔记'],
        registryAvailable: true,
        history: ['自填', '风'],
        taskCenterAvailable: false,
      }),
    ).toEqual(['风', '笔记', '自填']);
    expect(
      projectOptions({
        registry: [],
        registryAvailable: false,
        history: ['自填'],
        taskCenterAvailable: false,
      }),
    ).toEqual(['自填']);
  });

  it('汇总去掉了什么的提示：没去掉就不说', () => {
    expect(removedText({ images: 2, paths: 0, titles: 1, emails: 0, secrets: 1 })).toBe(
      '已去掉截图 2 处、窗口标题 1 处、密钥 1 处',
    );
    expect(removedText({ images: 0 })).toBe('');
  });

  it('长正文只露前一段，标出被截断', () => {
    const long = '字'.repeat(PREVIEW_MAX_CHARS + 10);
    const preview = previewOf(long);
    expect(preview.clipped).toBe(true);
    expect([...preview.text].length).toBe(PREVIEW_MAX_CHARS + 1);
    expect(previewOf('短')).toEqual({ text: '短', clipped: false });
  });

  it('空状态按页签和是否在筛选说不同的话', () => {
    expect(emptyText('pending', false)).toContain('快捷键');
    expect(emptyText('trashed', false)).toBe('归档里还没有随手记');
    expect(emptyText('archived', false)).toBe('归档里还没有随手记');
    expect(emptyText('archived', true)).toContain('筛选');
  });
});
