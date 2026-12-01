import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  deliveryMarkdown,
  handoffFolderName,
  relatedMemoryMarkdown,
  sessionMarkdown,
  taskCardMarkdown,
  writeHandoff,
  type HandoffDeps,
} from './task-handoff';

const NOW = Date.UTC(2026, 10, 30, 8, 0, 0);

const TASK = {
  id: 'task-7',
  title: '修好登录页: 按钮 <错位>',
  status: 'accepted',
  statusLabel: '通过',
  lastMemberId: 'feng',
  lastSessionId: 'session-7',
  goal: '登录按钮和输入框对齐',
  steps: ['量间距', '改样式'],
  verify: '截图里按钮和输入框左边对齐',
  writeScope: ['apps/ui/src/login.css'],
  submission: {
    summary: '改了左边距',
    changedFiles: ['apps/ui/src/login.css'],
    artifacts: [{ path: 'shots/login.png' }],
  },
  review: { note: '对齐了' },
};

/** 假的文件读写：只记下写了什么、拷了什么，不碰磁盘。 */
function fakeDeps(options: { existing?: string[]; failCopy?: string } = {}) {
  const dirs: string[] = [];
  const files = new Map<string, string>();
  const copies: [string, string][] = [];
  const existing = new Set(options.existing ?? []);
  const deps: HandoffDeps = {
    mkdir: (path) => {
      dirs.push(path);
      return Promise.resolve();
    },
    writeFile: (path, text) => {
      files.set(path, text);
      return Promise.resolve();
    },
    copyFile: (from, to) => {
      if (from === options.failCopy) return Promise.reject(new Error('被占用'));
      copies.push([from, to]);
      return Promise.resolve();
    },
    exists: (path) => existing.has(path),
  };
  return { deps, dirs, files, copies };
}

describe('任务资料包文件夹名', () => {
  it('Windows 不认的字符换成短横，太长截到 40 个字', () => {
    expect(handoffFolderName(TASK)).toBe('交接-task-7-修好登录页- 按钮 -错位-');
    expect(handoffFolderName({ id: 'a', title: '长'.repeat(60) })).toBe(
      `交接-a-${'长'.repeat(40)}`,
    );
    expect(handoffFolderName({})).toBe('交接-任务-无标题');
  });
});

describe('任务卡和交付清单', () => {
  it('任务卡写清要做成什么、步骤、怎么验、改哪些、交回和验收', () => {
    const card = taskCardMarkdown(TASK, NOW);
    expect(card).toContain('# 修好登录页: 按钮 <错位>');
    expect(card).toContain('- 状态：通过');
    expect(card).toContain('- 成员：feng');
    expect(card).toContain('1. 量间距\n2. 改样式');
    expect(card).toContain('截图里按钮和输入框左边对齐');
    expect(card).toContain('- apps/ui/src/login.css');
    expect(card).toContain('改了左边距');
    expect(card).toContain('对齐了');
  });

  it('没派、没交的任务照样写得出，不留空段', () => {
    const card = taskCardMarkdown({ id: 'x', title: '查资料', status: 'queued' }, NOW);
    expect(card).toContain('- 成员：还没派');
    expect(card).toContain('## 交回\n\n还没交');
    expect(card).toContain('## 验收\n\n还没验收');
    expect(card).toContain('- 只读，或没写');
  });

  it('交付清单列出每个文件，没拷成的写原因', () => {
    const text = deliveryMarkdown(TASK, [
      { relative: 'apps/ui/src/login.css', absolute: 'D:/w/apps/ui/src/login.css' },
      { relative: 'shots/login.png', absolute: null, problem: '文件不在了' },
    ]);
    expect(text).toContain('改动 1 个文件，交付清单里一共 2 项');
    expect(text).toContain('- apps/ui/src/login.css\n');
    expect(text).toContain('- shots/login.png：没拷，文件不在了');
    expect(deliveryMarkdown({}, [])).toContain('这件活没有交付文件');
  });
});

describe('相关记忆', () => {
  it('写出处和行号，原文逐行引用，密钥先打码', () => {
    const secret = ['sk', 'ant', 'api03', 'q'.repeat(40)].join('-');
    const text = relatedMemoryMarkdown({
      passages: [
        {
          file: '记忆/界面.md',
          heading: '按钮',
          startLine: 3,
          endLine: 5,
          text: `按钮左边对齐输入框\n\n密钥 ${secret}`,
        },
      ],
    });
    expect(text).toContain('找到 1 段');
    expect(text).toContain('## 记忆/界面.md 第 3–5 行 · 按钮');
    expect(text).toContain('> 按钮左边对齐输入框\n>\n> 密钥');
    expect(text).not.toContain(secret);
  });

  it('没找到、没设知识目录，都写一句为什么', () => {
    expect(relatedMemoryMarkdown({ passages: [] })).toContain('没找到和这件活相关的段落');
    expect(relatedMemoryMarkdown({ problem: '设置里还没选资料文件夹' })).toContain(
      '没找相关记忆：设置里还没选资料文件夹',
    );
  });
});

describe('会话', () => {
  it('执行条排成 Markdown；什么都没留下是 null', () => {
    const text = sessionMarkdown(
      { bars: [{ title: '读文件', body: 'login.css' }], steps: [{ id: 's1', status: 'ok' }] },
      '修好登录页',
      NOW,
    );
    expect(text).toContain('# 会话：修好登录页');
    expect(text).toContain('- 读文件：login.css');
    expect(text).toContain('- s1：ok');
    expect(sessionMarkdown({ bars: [], steps: [] }, '空', NOW)).toBeNull();
    expect(sessionMarkdown(null, '空', NOW)).toBeNull();
  });
});

describe('写任务资料包', () => {
  const files = [
    { relative: 'apps/ui/src/login.css', absolute: 'D:/w/apps/ui/src/login.css' },
    { relative: 'shots\\login.png', absolute: 'D:/w/shots/login.png' },
    { relative: 'gone.txt', absolute: null, problem: '文件不在了' },
  ];

  it('写齐四份说明，产物按原来的目录结构拷进「产物」', async () => {
    const fake = fakeDeps();
    const result = await writeHandoff(
      'D:/out',
      {
        task: TASK,
        sessionMarkdown: '# 会话\n',
        files,
        related: { passages: [] },
        now: NOW,
      },
      fake.deps,
    );
    const folder = join('D:/out', handoffFolderName(TASK));
    expect(result).toEqual({ folder, copied: 2, missing: ['gone.txt'] });
    expect([...fake.files.keys()].map((path) => path.slice(folder.length + 1))).toEqual([
      '任务卡.md',
      '会话.md',
      '交付清单.md',
      '相关记忆.md',
    ]);
    expect(fake.copies).toEqual([
      ['D:/w/apps/ui/src/login.css', join(folder, '产物', 'apps', 'ui', 'src', 'login.css')],
      ['D:/w/shots/login.png', join(folder, '产物', 'shots', 'login.png')],
    ]);
  });

  it('同名文件夹已经有了就加序号，不盖掉上一次导出的', async () => {
    const base = join('D:/out', handoffFolderName(TASK));
    const fake = fakeDeps({ existing: [base, `${base}-2`] });
    const result = await writeHandoff(
      'D:/out',
      { task: TASK, sessionMarkdown: null, files: [], related: { passages: [] }, now: NOW },
      fake.deps,
    );
    expect(result.folder).toBe(`${base}-3`);
    expect(fake.files.get(join(result.folder, '会话.md'))).toContain('会话记录没取到');
  });

  it('拷不成的文件记进没拷成，其余照拷', async () => {
    const fake = fakeDeps({ failCopy: 'D:/w/apps/ui/src/login.css' });
    const result = await writeHandoff(
      'D:/out',
      { task: TASK, sessionMarkdown: null, files, related: { passages: [] }, now: NOW },
      fake.deps,
    );
    expect(result.copied).toBe(1);
    expect(result.missing).toEqual(['apps/ui/src/login.css', 'gone.txt']);
  });
});
