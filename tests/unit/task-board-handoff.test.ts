import { describe, expect, it } from 'vitest';

interface HandoffFile {
  relative: string;
  absolute: string | null;
  problem?: string;
}
interface HandoffPlan {
  folderName: string;
  documents: Record<string, string>;
  files: readonly HandoffFile[];
  missing: readonly string[];
}
interface RenderRun {
  bars: { title: string; body: string }[];
  steps: { id: string; status: string }[];
}
interface HandoffModule {
  deliveryManifestOf: (task: Record<string, unknown>) => HandoffFile[];
  deliveryMarkdown: (task: Record<string, unknown>, files: readonly HandoffFile[]) => string;
  handoffFolderName: (task: Record<string, unknown>) => string;
  handoffPlan: (
    task: Record<string, unknown>,
    files: readonly HandoffFile[],
    memory: Record<string, unknown>,
    run: RenderRun | null,
    now: number,
  ) => HandoffPlan;
  relatedMemoryMarkdown: (options: Record<string, unknown>) => string | null;
  sessionMarkdown: (run: RenderRun | null, title: string, now: number) => string | null;
  taskCardMarkdown: (task: Record<string, unknown>, now: number) => string;
}
const handoffUrl = new URL('../../plugins/task-board/server/handoff.mjs', import.meta.url).href;
const {
  deliveryManifestOf,
  deliveryMarkdown,
  handoffFolderName,
  handoffPlan,
  relatedMemoryMarkdown,
  sessionMarkdown,
  taskCardMarkdown,
} = (await import(handoffUrl)) as unknown as HandoffModule;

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
  workspace: { path: 'D:/w' },
  submission: {
    summary: '改了左边距',
    changedFiles: ['apps/ui/src/login.css'],
    artifacts: [{ path: 'shots/login.png' }],
  },
  review: { note: '对齐了' },
};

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

describe('交付清单来源', () => {
  it('从 changedFiles 和 artifacts 取文件，按 workspace.path 拼绝对位置', () => {
    expect(deliveryManifestOf(TASK)).toEqual([
      { relative: 'apps/ui/src/login.css', absolute: 'D:/w/apps/ui/src/login.css' },
      { relative: 'shots/login.png', absolute: 'D:/w/shots/login.png' },
    ]);
  });

  it('没有 workspace.path 时用 repoPath', () => {
    const task = { ...TASK, workspace: undefined, repoPath: 'D:/repo' };
    expect(deliveryManifestOf(task)).toEqual([
      { relative: 'apps/ui/src/login.css', absolute: 'D:/repo/apps/ui/src/login.css' },
      { relative: 'shots/login.png', absolute: 'D:/repo/shots/login.png' },
    ]);
  });

  it('artifacts 自带绝对位置时照用，重复的相对路径只留一份', () => {
    const task = {
      submission: {
        changedFiles: ['a.txt', 'a.txt'],
        artifacts: [{ path: 'a.txt', absolutePath: 'D:/x/a.txt' }, { path: 'b.txt' }],
      },
    };
    expect(deliveryManifestOf(task)).toEqual([
      { relative: 'a.txt', absolute: 'D:/x/a.txt' },
      { relative: 'b.txt', absolute: null },
    ]);
  });
});

describe('交接计划（纯函数）', () => {
  const files = [
    { relative: 'apps/ui/src/login.css', absolute: 'D:/w/apps/ui/src/login.css' },
    { relative: 'shots\\login.png', absolute: 'D:/w/shots/login.png' },
    { relative: 'gone.txt', absolute: null, problem: '文件不在了' },
  ];
  const run = {
    bars: [{ title: '读文件', body: 'login.css' }],
    steps: [{ id: 's1', status: 'ok' }],
  };

  it('四份文本齐全，待拷清单就是 files，missing 列出没拷成的', () => {
    const plan = handoffPlan(TASK, files, { passages: [] }, run, NOW);
    expect(plan.folderName).toBe('交接-task-7-修好登录页- 按钮 -错位-');
    expect(Object.keys(plan.documents)).toEqual([
      '任务卡.md',
      '会话.md',
      '交付清单.md',
      '相关记忆.md',
    ]);
    expect(plan.documents['任务卡.md']).toContain('- 成员：feng');
    expect(plan.documents['会话.md']).toContain('# 会话：修好登录页');
    expect(plan.documents['交付清单.md']).toContain('一共 3 项');
    expect(plan.documents['相关记忆.md']).toContain('没找到和这件活相关的段落');
    expect(plan.files).toBe(files);
    expect(plan.missing).toEqual(['gone.txt']);
  });

  it('没有会话时用默认说明文本', () => {
    const plan = handoffPlan(TASK, [], { passages: [] }, { bars: [], steps: [] }, NOW);
    expect(plan.documents['会话.md']).toContain('会话记录没取到');
    expect(plan.missing).toEqual([]);
  });
});
