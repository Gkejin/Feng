import { describe, expect, it } from 'vitest';
import type { MemoEntry } from './api';
import {
  bulkActionsOf,
  emptyText,
  keepVisible,
  previewOf,
  PREVIEW_MAX_CHARS,
  projectOptions,
  removedText,
  rowStatusAction,
  selectedInOrder,
  sourceText,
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

  it('批量操作：回收站里只能还原、彻底删除，别的页签能汇总和转任务', () => {
    expect(bulkActionsOf('trashed')).toEqual(['restore', 'purge']);
    expect(bulkActionsOf('pending')).toEqual(['summary', 'task', 'archive', 'trash']);
    expect(bulkActionsOf('archived')).toContain('restore');
  });

  it('单条行尾操作按状态换', () => {
    expect(rowStatusAction('pending')).toEqual({ label: '归档', to: 'archived' });
    expect(rowStatusAction('archived').to).toBe('pending');
    expect(rowStatusAction('dispatched').to).toBe('pending');
    expect(rowStatusAction('trashed')).toEqual({ label: '还原', to: 'pending' });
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
    expect(emptyText('trashed', false)).toBe('回收站是空的');
    expect(emptyText('archived', true)).toContain('筛选');
  });
});
