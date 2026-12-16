import { describe, expect, it } from 'vitest';
import {
  addFieldsOf,
  allChecked,
  batchNotice,
  checkedRepos,
  discoverReplyOf,
  discoverViewOf,
  initialChoices,
  markRegistered,
  submitLabel,
  summaryText,
  withAllChecked,
  type DiscoverState,
} from './discover-model';

const openLib = {
  path: '/code/open-lib',
  name: 'open-lib',
  remoteUrl: 'https://example.com/open-lib.git',
  suggestedVisibility: 'open-source',
  visibilityReasonText: '根目录有许可证文件，像是开源项目',
  memoryProject: 'open-lib',
  registeredId: null,
};
const notes = {
  path: '/code/notes',
  name: '',
  remoteUrl: null,
  suggestedVisibility: 'private',
  visibilityReasonText: '没有远程仓库，只在这台电脑上',
  memoryProject: null,
  registeredId: null,
};
const known = { ...notes, path: '/code/known', name: 'known', registeredId: 'p-1' };

function done(fields: Record<string, unknown>): Extract<DiscoverState, { kind: 'done' }> {
  const reply = discoverReplyOf(fields);
  if (reply?.kind !== 'found') throw new Error('应该读出找到的结果');
  return { ...reply, kind: 'done' };
}

describe('在这台电脑上找项目：回执和状态', () => {
  it('读回执：名字空了用路径最后一段，重复路径只留一条，坏条目跳过', () => {
    const state = done({
      discovered: [openLib, notes, { ...openLib }, 'bad', { path: '' }],
      scanned: 42,
      truncated: false,
    });
    expect(state.repos.map((repo) => repo.name)).toEqual(['open-lib', 'notes']);
    expect(state.repos[0]).toMatchObject({
      hasRemote: true,
      suggestedVisibility: 'open-source',
      registered: false,
    });
    expect(state.repos[1]).toMatchObject({ hasRemote: false, suggestedVisibility: 'private' });
    expect(state.scanned).toBe(42);
  });

  it('选文件夹点了取消回 canceled，格式不对回 null', () => {
    expect(discoverReplyOf({ ok: true, canceled: true })).toEqual({ kind: 'canceled' });
    expect(discoverReplyOf({ ok: true })).toBeNull();
    expect(discoverReplyOf({ discovered: 'x' })).toBeNull();
  });

  it('五种状态：在找、出错、一个没找到、全登记过、有能勾的', () => {
    expect(discoverViewOf({ kind: 'running' })).toBe('running');
    expect(discoverViewOf({ kind: 'error', error: '超时' })).toBe('error');
    expect(discoverViewOf(done({ discovered: [], scanned: 9 }))).toBe('none');
    expect(discoverViewOf(done({ discovered: [known] }))).toBe('all-registered');
    expect(discoverViewOf(done({ discovered: [known, notes] }))).toBe('list');
  });

  it('总述写清看了几个文件夹、找到几个、几个已登记，数字前后有空格', () => {
    expect(summaryText(done({ discovered: [openLib], scanned: 12 }))).toBe(
      '看了 12 个文件夹，找到 1 个项目',
    );
    expect(summaryText(done({ discovered: [openLib, known], scanned: 3 }))).toBe(
      '看了 3 个文件夹，找到 2 个项目，其中 1 个已经登记过',
    );
    expect(done({ discovered: [], truncated: true }).truncated).toBe(true);
  });
});

describe('在这台电脑上找项目：勾选和登记', () => {
  const state = done({ discovered: [openLib, notes, known], scanned: 5 });

  it('刚找完一个都不勾，分类按猜的预选，已登记的不进选择', () => {
    const choices = initialChoices(state.repos);
    expect(Object.keys(choices)).toEqual(['/code/open-lib', '/code/notes']);
    expect(choices['/code/open-lib']).toEqual({ checked: false, visibility: 'open-source' });
    expect(checkedRepos(state.repos, choices)).toEqual([]);
    expect(submitLabel(0, false)).toBe('先勾要登记的项目');
  });

  it('全选只勾还没登记的，取消全选全部放开，改过的分类不丢', () => {
    const base = initialChoices(state.repos);
    const changed = {
      ...base,
      '/code/notes': { checked: false, visibility: 'open-source' as const },
    };
    const all = withAllChecked(state.repos, changed, true);
    expect(allChecked(state.repos, all)).toBe(true);
    expect(all['/code/notes']?.visibility).toBe('open-source');
    expect(checkedRepos(state.repos, all).map((repo) => repo.name)).toEqual(['open-lib', 'notes']);
    expect(submitLabel(2, false)).toBe('登记勾选的 2 个');
    expect(allChecked(state.repos, withAllChecked(state.repos, all, false))).toBe(false);
  });

  it('登记参数照这一行：名字、所选分类、资料目录，说明留空', () => {
    const repo = state.repos[0];
    if (repo === undefined) throw new Error('缺一行');
    expect(addFieldsOf(repo, { checked: true, visibility: 'private' })).toEqual({
      path: '/code/open-lib',
      name: 'open-lib',
      visibility: 'private',
      note: '',
      memoryProject: 'open-lib',
    });
  });

  it('登记完成功的标成已登记，结果说成一句', () => {
    const marked = markRegistered(state.repos, new Set(['/code/open-lib']));
    expect(marked.find((repo) => repo.path === '/code/open-lib')?.registered).toBe(true);
    expect(batchNotice(['open-lib'], 0)).toBe('已登记「open-lib」');
    expect(batchNotice(['a', 'b'], 0)).toBe('已登记 2 个项目');
    expect(batchNotice(['a'], 1)).toBe('已登记 1 个，1 个没登记上，原因写在各自那一行');
    expect(batchNotice([], 2)).toBe('2 个没登记上，原因写在各自那一行');
    expect(submitLabel(3, true)).toBe('正在登记…');
  });
});
