import { describe, expect, it } from 'vitest';
import {
  countsOf,
  filterProjects,
  folderFacts,
  folderInfoOf,
  gateHeadline,
  gateLine,
  gateModeText,
  gateResultOf,
  issueLocation,
  projectOf,
  projectsOf,
  statusText,
} from './model';

const raw = [
  {
    id: 'p-aaaaaa',
    name: '乙工具',
    rootPath: 'D:/work/tool',
    visibility: 'private',
    status: 'ok',
    note: '内部用',
  },
  {
    id: 'p-bbbbbb',
    name: '甲组件库',
    rootPath: 'D:/oss/ui-kit',
    visibility: 'open-source',
    status: 'missing',
    gateEnabled: true,
    lastGate: { at: 10, ok: false, total: 2, scanned: 5, truncated: false },
  },
  { id: '', name: '坏的', rootPath: 'D:/x', visibility: 'private' },
  { id: 'p-cccccc', name: '丙', rootPath: 'D:/c', visibility: 'public' },
];

describe('项目页数据整理', () => {
  it('projectsOf 丢掉缺字段和分类不对的，状态不认识的当读不了', () => {
    const projects = projectsOf(raw);
    expect(projects.map((item) => item.id).sort()).toEqual(['p-aaaaaa', 'p-bbbbbb']);
    expect(projectOf({ ...raw[0], status: 'weird' })?.status).toBe('unreadable');
    expect(projectsOf('nope')).toEqual([]);
  });

  it('按分类筛、按名字说明路径搜，不分大小写', () => {
    const projects = projectsOf(raw);
    expect(filterProjects(projects, 'open-source', '').map((item) => item.id)).toEqual([
      'p-bbbbbb',
    ]);
    expect(filterProjects(projects, 'all', 'UI-KIT').map((item) => item.id)).toEqual(['p-bbbbbb']);
    expect(filterProjects(projects, 'all', '内部').map((item) => item.id)).toEqual(['p-aaaaaa']);
    expect(filterProjects(projects, 'private', 'ui-kit')).toEqual([]);
    expect(countsOf(projects)).toEqual({ all: 2, 'open-source': 1, private: 1 });
  });

  it('卡片文案：路径状态、上次体检、门禁档位', () => {
    expect(statusText('ok')).toBe('');
    expect(statusText('missing')).toBe('路径找不到');
    const open = projectOf(raw[1])!;
    expect(gateLine(open.lastGate, '昨天')).toBe('上次体检（昨天）：2 条问题');
    expect(
      gateLine({ at: 1, ok: true, total: 0, scanned: 12, truncated: false, incomplete: false }, ''),
    ).toBe('上次体检：通过，查了 12 个文件');
    // 没走完：一条问题没有也不说通过（复审 R15）。
    expect(
      gateLine({ at: 1, ok: false, total: 0, scanned: 12, truncated: true, incomplete: true }, ''),
    ).toBe('上次体检：没查完（文件太多或目录太深），不算通过');
    expect(
      gateLine({ at: 1, ok: false, total: 2, scanned: 12, truncated: true, incomplete: true }, ''),
    ).toBe('上次体检：2 条问题，而且没查完');
    expect(gateLine(null, '')).toBe('还没做过公开体检');
    expect(gateModeText('private', false)).toBe('并回前只查密钥和令牌');
    expect(gateModeText('open-source', true)).toContain('本机用户目录');
  });

  it('文件夹信息和体检结果的读法', () => {
    const info = folderInfoOf({
      path: 'D:/oss/x',
      status: 'ok',
      suggestedName: 'x',
      isGit: true,
      memoryProject: 'x',
    });
    expect(info && folderFacts(info)).toEqual([
      '是版本库',
      '没有 README.md',
      '没有 AGENTS.md',
      '记忆仓库里有同名资料「x」',
    ]);
    expect(folderInfoOf({ status: 'ok' })).toBeNull();
    const result = gateResultOf({
      passed: false,
      scanned: 3,
      files: 4,
      total: 5,
      issues: [
        { kind: 'secret', file: 'a.ts', line: 2, message: '疑似密钥或令牌' },
        { kind: 'user-data', file: 'app.db', line: null, message: '数据' },
        { kind: 'x', file: '', line: 1 },
      ],
    });
    expect(result?.issues.map(issueLocation)).toEqual(['a.ts 第 2 行', 'app.db']);
    expect(result && gateHeadline(result)).toBe('有 5 条问题，下面列出前 2 条');
    expect(gateResultOf({ ok: true })).toBeNull();
    const unfinished = gateResultOf({ passed: false, scanned: 7, total: 0, incomplete: true });
    expect(unfinished && gateHeadline(unfinished)).toBe(
      '没查完：文件太多或目录太深，只查了 7 个文件，不算通过',
    );
  });
});
