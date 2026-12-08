import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

interface SourceSnapshot {
  head: string;
  status: string;
  files: Record<string, string>;
}

interface SourceGuardModule {
  sourceSnapshot: (deps: {
    git: (args: string[]) => string;
    readFile: (path: string) => string;
  }) => SourceSnapshot;
  sourceChangesDuring: (
    before: SourceSnapshot,
    after: SourceSnapshot,
    changedBetween?: string[],
  ) => string[];
}

// 脚本是 .mjs，动态 import 后自己断言类型，和 tests/unit 里其他脚本测试同一套写法。
const scriptUrl = new URL('../../scripts/build-source-guard.mjs', import.meta.url).href;
const { sourceChangesDuring, sourceSnapshot } = (await import(scriptUrl)) as SourceGuardModule;

function snapshot(head: string, status: string, files: Record<string, string>): SourceSnapshot {
  return { head, status, files };
}

function sha1(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}

describe('出包途中源码守卫', () => {
  it('拍快照记下 HEAD、状态行和每个未提交文件的 sha1', () => {
    const head = 'abcdef123456';
    const status = ' M src/changed.ts\n?? plugins/new.ts';
    const contents: Record<string, string> = {
      'src/changed.ts': 'const a = 1;',
      'plugins/new.ts': 'export const b = 2;',
    };
    const result = sourceSnapshot({
      git: (args) => (args[0] === 'rev-parse' ? head : status),
      readFile: (path) => contents[path] ?? '',
    });
    expect(result.head).toBe(head);
    expect(result.status).toBe(status);
    expect(result.files['src/changed.ts']).toBe(sha1('const a = 1;'));
    expect(result.files['plugins/new.ts']).toBe(sha1('export const b = 2;'));
  });

  it('前后没有任何改动时返回空数组', () => {
    const before = snapshot('h1', '', {});
    expect(sourceChangesDuring(before, before, [])).toEqual([]);
  });

  it('未提交文件内容变了算改动', () => {
    const before = snapshot('h1', ' M plugins/task-board/client/ui/CenterFinished.tsx', {
      'plugins/task-board/client/ui/CenterFinished.tsx': sha1('改之前的代码'),
    });
    const after = snapshot('h1', ' M plugins/task-board/client/ui/CenterFinished.tsx', {
      'plugins/task-board/client/ui/CenterFinished.tsx': sha1('改了一半的代码'),
    });
    expect(sourceChangesDuring(before, after, [])).toEqual([
      'plugins/task-board/client/ui/CenterFinished.tsx',
    ]);
  });

  it('新出现的未跟踪文件算改动', () => {
    const before = snapshot('h1', '', {});
    const after = snapshot('h1', '?? plugins/task-board/client/ui/approval-history.ts', {
      'plugins/task-board/client/ui/approval-history.ts': sha1('新文件内容'),
    });
    expect(sourceChangesDuring(before, after, [])).toEqual([
      'plugins/task-board/client/ui/approval-history.ts',
    ]);
  });

  it('HEAD 前进、提交里改到 plugins 下文件算改动，路径排序去重', () => {
    const before = snapshot('h1', '', {});
    const after = snapshot('h2', '', {});
    const between = [
      'plugins/task-board/client/ui/CenterFinished.tsx',
      'plugins/task-board/client/ui/approval-history.ts',
      'plugins/task-board/client/ui/CenterFinished.tsx',
    ];
    expect(sourceChangesDuring(before, after, between)).toEqual([
      'plugins/task-board/client/ui/CenterFinished.tsx',
      'plugins/task-board/client/ui/approval-history.ts',
    ]);
  });

  it('只动 tests/ 或 docs/ 不算改动', () => {
    const before = snapshot('h1', '', {});
    const after = snapshot('h1', ' M tests/unit/x.test.ts\n M docs/说明.md', {
      'tests/unit/x.test.ts': sha1('a'),
      'docs/说明.md': sha1('b'),
    });
    expect(sourceChangesDuring(before, after, ['docs/说明.md', 'tests/unit/x.test.ts'])).toEqual(
      [],
    );
  });

  it('状态行首带空格（ M plugins/a.mjs）也取对路径、内容变了能查出', () => {
    const status = ' M plugins/a.mjs';
    const before = sourceSnapshot({
      git: (args) => (args[0] === 'rev-parse' ? 'h1' : status),
      readFile: (path) => (path === 'plugins/a.mjs' ? '旧内容' : ''),
    });
    // 行首的状态位（空格）没被 trim 掉，路径取的是完整的 plugins/a.mjs。
    expect(before.files['plugins/a.mjs']).toBe(sha1('旧内容'));
    expect(before.files['s/a.mjs']).toBeUndefined();

    const after = sourceSnapshot({
      git: (args) => (args[0] === 'rev-parse' ? 'h1' : status),
      readFile: (path) => (path === 'plugins/a.mjs' ? '新内容' : ''),
    });
    expect(sourceChangesDuring(before, after, [])).toEqual(['plugins/a.mjs']);
  });

  it('中文 docs 路径的改动不算', () => {
    const status = ' M docs/测试状态/说明.md';
    const after = sourceSnapshot({
      git: (args) => (args[0] === 'rev-parse' ? 'h1' : status),
      readFile: (path) => (path === 'docs/测试状态/说明.md' ? '改了' : ''),
    });
    // 中文路径按原文取到（没被引号转义），仍因为落在 docs/ 下被忽略。
    expect(after.files['docs/测试状态/说明.md']).toBe(sha1('改了'));
    expect(sourceChangesDuring(snapshot('h1', '', {}), after, [])).toEqual([]);
  });
});
