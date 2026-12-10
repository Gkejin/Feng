// 覆盖：plugins/knowledge（真宿主作用域能力下从任务中心 repoPath 补 repoRoot，推不出来下次再推，每步记日志）
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities.ts';

const 插件地址 = fileURLToPath(
  new URL('../../plugins/knowledge/server/index.mjs', import.meta.url),
);
const 正斜杠 = (path: string): string => path.split(String.fromCharCode(92)).join('/');

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function 临时目录(): string {
  const dir = mkdtempSync(join(tmpdir(), 'krh-'));
  made.push(dir);
  return dir;
}

interface 服务 {
  search(
    directory: string,
    question: string,
    limit?: number,
  ): Promise<{ passages: { path: string }[] }>;
  mcp(command: Record<string, unknown>): Promise<{ passages: { path: string }[] }>;
}

/** 用真宿主的作用域能力起资料库插件；center 可随时改成 null 模拟任务中心还没装载。 */
async function 造真宿主(opts: {
  仓库: string;
  资料目录: string;
  tasks: { repoPath: string }[] | null;
  repoInferTimeoutMs?: number;
  view?: () => unknown;
  限制范围?: boolean;
}) {
  const { default: apply } = (await import(插件地址 + '?t=' + Date.now())) as {
    default: (ctx: unknown, resources: unknown) => () => void;
  };
  const root = 临时目录();
  const dataDir = join(root, '数据文件夹', '设置', '插件数据', 'knowledge');
  const pluginDir = join(root, '插件', 'knowledge');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(pluginDir, { recursive: true });
  const values: Record<string, unknown> = {};
  if (opts.限制范围) values['knowledge.directory'] = opts.资料目录;
  const patches: Record<string, unknown>[] = [];
  let centerValue: unknown =
    opts.tasks === null ? null : { view: opts.view ?? (() => ({ tasks: opts.tasks })) };
  const 新任务 = (tasks: { repoPath: string }[] | null): unknown =>
    tasks === null ? null : { view: () => ({ tasks }) };
  const center = {
    get: () => centerValue,
  };
  const caps = createPluginCapabilities('knowledge', {
    pluginDir,
    dataDir,
    allow: [opts.资料目录, join(root, '数据文件夹', '缓存', '知识库')],
  });
  let 服务: 服务 | undefined;
  const 停止 = apply(
    {
      ...caps,
      reflect: { get: (name: string) => (name === 'task-board:center' ? center.get() : undefined) },
      'settings:service': {
        all: () => Promise.resolve({ values }),
        set: (key: string, value: unknown) => {
          values[key] = value;
          patches.push({ [key]: value });
          return { applied: true };
        },
      },
    },
    {
      dataDir,
      pluginDir,
      provide: (name: string, value: unknown) => {
        if (name === 'service') 服务 = value as 服务;
        return { dispose: () => undefined };
      },
      knowledgeIndexFile: join(root, '数据文件夹', '缓存', '知识库', 'knowledge.sqlite'),
      indexRefreshIntervalMs: 0,
      repoInferTimeoutMs: opts.repoInferTimeoutMs,
      ...(opts.限制范围
        ? {
            knowledgeScope: () =>
              Promise.resolve({ directory: opts.资料目录, roots: [opts.资料目录] }),
          }
        : {}),
    },
  );
  if (服务 === undefined) throw new Error('插件没提供服务');
  return {
    服务,
    patches,
    values,
    设任务: (tasks: { repoPath: string }[] | null) => {
      centerValue = 新任务(tasks);
    },
    日志文本: () => {
      // 推断日志按数据文件夹那层写（和调用.jsonl 同级），不是插件私有数据目录深处。
      try {
        return readFileSync(join(root, '数据文件夹', '知识日志', '仓库推断.jsonl'), 'utf8');
      } catch {
        return '';
      }
    },
    旧日志路径: join(dataDir, '知识日志', '仓库推断.jsonl'),
    日志路径: join(root, '数据文件夹', '知识日志', '仓库推断.jsonl'),
    停止,
  };
}

function 造仓库(根: string): string {
  const 仓库 = join(根, '风源码');
  const dir = join(仓库, 'docs', '代码结构');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '检索.md'), '# 代码结构\n\nwatchAlert 看门狗预警写在这里。\n');
  return 仓库;
}

describe('真宿主作用域下从任务中心 repoPath 补 repoRoot', () => {
  const 原根 = process.env['FENG_REPO_ROOT'];
  afterEach(() => {
    if (原根 === undefined) delete process.env['FENG_REPO_ROOT'];
    else process.env['FENG_REPO_ROOT'] = 原根;
  });

  it('任务中心晚到：首次推不出来不记死，任务到了下次搜索推出并写进设置，docs/代码结构 可搜到', async () => {
    process.env['FENG_REPO_ROOT'] = join(临时目录(), '程序', 'resources', 'app.asar');
    const 根 = 临时目录();
    const 仓库 = 造仓库(根);
    const 资料目录 = join(根, '我的资料');
    mkdirSync(资料目录, { recursive: true });
    // 开机第一次搜索：任务中心服务还没装载（center 为 null）。
    const host = await 造真宿主({ 仓库, 资料目录, tasks: null });
    try {
      const 首次 = await host.服务.search(资料目录, 'watchAlert', 10);
      expect(首次.passages.map((p) => 正斜杠(p.path))).not.toContain(
        正斜杠(join(仓库, 'docs', '代码结构', '检索.md')),
      );
      expect(host.patches).toEqual([]);
      // 日志异步落盘：等它写完再断言，每步成败都记了一行。
      await (async () => {
        for (let i = 0; i < 50; i++) {
          const text = host.日志文本();
          if (text.includes('取任务中心服务') && text.includes('下次搜索再推')) return;
          await new Promise((res) => setTimeout(res, 20));
        }
      })();
      expect(host.日志文本()).toContain('取任务中心服务');
      expect(host.日志文本()).toContain('下次搜索再推');

      // 任务中心装载好，repoPath 指向真仓库：下次搜索应推出、写设置、搜得到文档。
      host.设任务([{ repoPath: 仓库 }]);
      const 再次 = await host.服务.search(资料目录, 'watchAlert', 10);
      const 路径表 = 再次.passages.map((p) => 正斜杠(p.path));
      expect(路径表).toContain(正斜杠(join(仓库, 'docs', '代码结构', '检索.md')));
      expect(host.values['knowledge.repoRoot']).toBe(仓库);
      for (let i = 0; i < 50 && !host.日志文本().includes('"步骤":"推断结束","成功":true'); i++) {
        await new Promise((res) => setTimeout(res, 20));
      }
      // 路径在真宿主下会被 8.3 短名改写，断言步骤与成功标志，不比对完整路径字面量。
      expect(host.日志文本()).toContain('"步骤":"推断结束","成功":true');
      expect(host.日志文本()).toContain('探目录 docs/代码结构');
      // 日志按数据文件夹那层写；旧的插件私有目录深处不该再有第二份。
      expect(host.日志路径).toContain(join('知识日志', '仓库推断.jsonl'));
      expect(existsSync(host.旧日志路径)).toBe(false);
    } finally {
      host.停止();
    }
  });

  it('任务中心 view 永不返回时，带 dir 的搜索在时限内回结果，超时写进数据文件夹的推断日志', async () => {
    process.env['FENG_REPO_ROOT'] = join(临时目录(), '程序', 'resources', 'app.asar');
    const 根 = 临时目录();
    const 仓库 = 造仓库(根);
    const 资料目录 = join(根, '我的资料');
    mkdirSync(资料目录, { recursive: true });
    const host = await 造真宿主({
      仓库,
      资料目录,
      tasks: [{ repoPath: 仓库 }],
      view: () => new Promise(() => undefined),
      repoInferTimeoutMs: 80,
      限制范围: true,
    });
    try {
      const 起 = Date.now();
      const 结果 = await host.服务.mcp({
        type: 'knowledge',
        op: 'search',
        question: 'watchAlert',
        dir: 'docs/机制',
        limit: 10,
      });
      expect(Date.now() - 起).toBeLessThan(1_000);
      expect(Array.isArray(结果.passages)).toBe(true);
      expect(host.patches).toEqual([]);
      for (let i = 0; i < 50 && !host.日志文本().includes('推断结束'); i++) {
        await new Promise((res) => setTimeout(res, 20));
      }
      const 日志 = host.日志文本();
      expect(日志).toContain('"步骤":"读任务视图","成功":false');
      expect(日志).toContain('"步骤":"推断结束","成功":false');
      expect(existsSync(host.旧日志路径)).toBe(false);
    } finally {
      host.停止();
    }
  });
});
