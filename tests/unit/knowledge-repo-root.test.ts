// 覆盖：plugins/knowledge（资料库按源码仓库位置收三份文档、空值自动补、app.asar 跳过）
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const 插件地址 = fileURLToPath(
  new URL('../../plugins/knowledge/server/index.mjs', import.meta.url),
);

interface 服务 {
  search(
    directory: string,
    question: string,
    limit?: number,
  ): Promise<{ passages: { path: string }[] }>;
  mcp(command: Record<string, unknown>): Promise<{ passages: { path: string }[] }>;
}
interface 作用域fs {
  list(path: string): Promise<string[]>;
  readText(path: string): Promise<string>;
  readBytes(path: string): Promise<Uint8Array>;
  size(path: string): Promise<number>;
  modifiedAt(path: string): Promise<number>;
  mkdir(path: string): Promise<void>;
  writeText(path: string, text: string): Promise<void>;
  writeBytes(path: string, data: Uint8Array): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  realpath(path: string): Promise<string>;
}

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function 临时目录(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kr-' + (process.env['FENG_TEST_RUN_MARKER'] ?? '')));
  made.push(dir);
  return dir;
}

function 造作用域(): 作用域fs {
  return {
    list: (path) => readdir(path),
    readText: (path) => readFile(path, 'utf8'),
    readBytes: (path) => readFile(path),
    size: async (path) => {
      const info = await stat(path);
      if (!info.isFile()) throw new Error('not a file');
      return info.size;
    },
    modifiedAt: async (path) => (await stat(path)).mtimeMs,
    mkdir: (path) => {
      mkdirSync(path, { recursive: true });
      return Promise.resolve();
    },
    writeText: (path, text) => {
      writeFileSync(path, text);
      return Promise.resolve();
    },
    writeBytes: (path, data) => {
      writeFileSync(path, data);
      return Promise.resolve();
    },
    rename: async (from, to) => {
      const { renameSync } = await import('node:fs');
      renameSync(from, to);
    },
    realpath: async (path) => {
      const { realpath } = await import('node:fs/promises');
      return realpath(path);
    },
  };
}

async function 造插件(options: {
  repoRoot: string;
  values: Record<string, unknown>;
  tasks?: { repoPath: string }[];
  fs?: 作用域fs;
  viaReflect?: boolean;
  view?: () => unknown;
  repoInferTimeoutMs?: number;
  限制范围?: boolean;
}) {
  const { default: apply } = (await import(插件地址 + '?t=' + Date.now())) as {
    default: (ctx: unknown, resources: unknown) => () => void;
  };
  const root = 临时目录();
  const 资料目录 = join(root, '数据', '我的');
  const 插件数据目录 = join(root, '数据文件夹', '设置', '插件数据', 'knowledge');
  mkdirSync(资料目录, { recursive: true });
  mkdirSync(插件数据目录, { recursive: true });
  let 服务: 服务 | undefined;
  const patches: Record<string, unknown>[] = [];
  const values = { ...options.values };
  if (options.限制范围) values['knowledge.directory'] = 资料目录;
  const center = {
    view: options.view ?? (() => ({ tasks: options.tasks ?? [] })),
  };
  const 停止 = apply(
    {
      fs: () => options.fs ?? 造作用域(),
      'settings:service': {
        all: () => Promise.resolve({ values }),
        set: (key: string, value: unknown) => {
          values[key] = value;
          patches.push({ [key]: value });
          return { applied: true };
        },
      },
      ...(options.viaReflect
        ? {
            reflect: { get: (name: string) => (name === 'task-board:center' ? center : undefined) },
          }
        : { 'task-board:center': center }),
    },
    {
      dataDir: 插件数据目录,
      pluginDir: join(root, '数据文件夹'),
      provide: (name: string, value: unknown) => {
        if (name === 'service') 服务 = value as 服务;
        return { dispose: () => undefined };
      },
      knowledgeIndexFile: join(root, '数据文件夹', '缓存', '知识库', 'knowledge.sqlite'),
      indexRefreshIntervalMs: 0,
      repoInferTimeoutMs: options.repoInferTimeoutMs,
      ...(options.限制范围
        ? { knowledgeScope: () => Promise.resolve({ directory: 资料目录, roots: [资料目录] }) }
        : {}),
    },
  );
  if (服务 === undefined) throw new Error('插件没提供服务');
  return { 服务, 资料目录, patches, values, 停止 };
}

function 造仓库(根: string, 名字: string): string {
  const 仓库 = join(根, 名字);
  for (const 子目录 of ['docs/代码结构', 'docs/机制', 'docs/测试状态']) {
    mkdirSync(join(仓库, 子目录), { recursive: true });
  }
  writeFileSync(
    join(仓库, 'docs', '代码结构', '检索.md'),
    '# 代码结构\n\nwatchAlert 看门狗预警写在这里。\n',
  );
  writeFileSync(join(仓库, 'docs', '机制', '检索.md'), '# 机制\n\nwatchAlert 机制。\n');
  writeFileSync(
    join(仓库, 'docs', '测试状态', '测试状态.md'),
    '# 测试状态\n\nwatchAlert 看门狗预警测试状态。\n',
  );
  return 仓库;
}

const 正斜杠 = (path: string): string => path.split(String.fromCharCode(92)).join('/');

describe('资料库按 knowledge.repoRoot 收风的文档', () => {
  const 原根 = process.env['FENG_REPO_ROOT'];
  afterEach(() => {
    if (原根 === undefined) delete process.env['FENG_REPO_ROOT'];
    else process.env['FENG_REPO_ROOT'] = 原根;
  });

  it('设了仓库位置时代码结构、机制、测试状态三份都进索引', async () => {
    // 打包后的程序根目录：app.asar 里没有 docs/，默认范围一份文档都收不到。
    process.env['FENG_REPO_ROOT'] = join(临时目录(), '程序', 'resources', 'app.asar');
    const 仓库 = 造仓库(临时目录(), '风源码');
    const { 服务, 资料目录, 停止 } = await 造插件({
      repoRoot: 仓库,
      values: { 'knowledge.repoRoot': 仓库 },
    });
    try {
      const 结果 = await 服务.search(资料目录, 'watchAlert', 10);
      const 路径表 = 结果.passages.map((item) => 正斜杠(item.path));
      expect(路径表).toContain(正斜杠(join(仓库, 'docs', '代码结构', '检索.md')));
      expect(路径表).toContain(正斜杠(join(仓库, 'docs', '机制', '检索.md')));
      expect(路径表).toContain(正斜杠(join(仓库, 'docs', '测试状态', '测试状态.md')));
    } finally {
      停止();
    }
  });

  it('没设仓库位置时按任务中心 repoPath 里出现最多且有 docs/代码结构 的补一次', async () => {
    process.env['FENG_REPO_ROOT'] = join(临时目录(), '程序', 'resources', 'app.asar');
    const 仓库 = 造仓库(临时目录(), '风源码');
    const 别处 = join(临时目录(), '别的项目');
    mkdirSync(别处, { recursive: true });
    const { 服务, 资料目录, patches, values, 停止 } = await 造插件({
      repoRoot: '',
      values: {},
      tasks: [{ repoPath: 别处 }, { repoPath: 仓库 }, { repoPath: 仓库 }],
    });
    try {
      // 补写发生在第一次搜索建索引时：先跑搜索，再看设置有没有被补上。
      const 结果 = await 服务.search(资料目录, 'watchAlert', 10);
      expect(结果.passages.map((item) => 正斜杠(item.path))).toContain(
        正斜杠(join(仓库, 'docs', '代码结构', '检索.md')),
      );
      expect(patches).toEqual([{ 'knowledge.repoRoot': 仓库 }]);
      expect(values['knowledge.repoRoot']).toBe(仓库);
    } finally {
      停止();
    }
  });

  it('任务中心服务经 reflect.get 按全名取也能自动补', async () => {
    process.env['FENG_REPO_ROOT'] = join(临时目录(), '程序', 'resources', 'app.asar');
    const 仓库 = 造仓库(临时目录(), '风源码');
    const { 服务, 资料目录, patches, 停止 } = await 造插件({
      repoRoot: '',
      values: {},
      viaReflect: true,
      tasks: [{ repoPath: 仓库 }, { repoPath: 仓库 }],
    });
    try {
      const 结果 = await 服务.search(资料目录, 'watchAlert', 10);
      expect(结果.passages.map((item) => 正斜杠(item.path))).toContain(
        正斜杠(join(仓库, 'docs', '代码结构', '检索.md')),
      );
      expect(patches).toEqual([{ 'knowledge.repoRoot': 仓库 }]);
    } finally {
      停止();
    }
  });

  it('任务中心 view 一直不返回时，带 dir 的搜索在推断时限内返回，不把整轮拖到管道超时', async () => {
    process.env['FENG_REPO_ROOT'] = join(临时目录(), '程序', 'resources', 'app.asar');
    const 仓库 = 造仓库(临时目录(), '风源码');
    const { 服务, patches, 停止 } = await 造插件({
      repoRoot: '',
      values: {},
      tasks: [{ repoPath: 仓库 }],
      view: () => new Promise(() => undefined),
      repoInferTimeoutMs: 80,
      限制范围: true,
    });
    try {
      const 起 = Date.now();
      const 结果 = await 服务.mcp({
        type: 'knowledge',
        op: 'search',
        question: 'watchAlert',
        dir: 'docs/机制',
        limit: 10,
      });
      expect(Date.now() - 起).toBeLessThan(1_000);
      expect(Array.isArray(结果.passages)).toBe(true);
      // view 卡住时这一轮什么也没推出来，设置没被写脏。
      expect(patches).toEqual([]);
    } finally {
      停止();
    }
  });

  it('超时那轮后台接着推完照样写进设置，下次启动按存盘位置直接用', async () => {
    process.env['FENG_REPO_ROOT'] = join(临时目录(), '程序', 'resources', 'app.asar');
    const 仓库 = 造仓库(临时目录(), '风源码');
    let 放行 = false;
    const { 服务, patches, 停止 } = await 造插件({
      repoRoot: '',
      values: {},
      view: () =>
        new Promise((resolve) => {
          const 等 = () => (放行 ? resolve({ tasks: [{ repoPath: 仓库 }] }) : setTimeout(等, 20));
          等();
        }),
      repoInferTimeoutMs: 60,
      限制范围: true,
    });
    try {
      const 起 = Date.now();
      const 第一次 = await 服务.mcp({
        type: 'knowledge',
        op: 'search',
        question: 'watchAlert',
        dir: 'docs/代码结构',
        limit: 5,
      });
      expect(Date.now() - 起).toBeLessThan(1_000);
      expect(Array.isArray(第一次.passages)).toBe(true);
      // 前台超时没写盘；放行后后台补推落地。
      放行 = true;
      for (let i = 0; i < 100 && patches.length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      expect(patches).toContainEqual({ 'knowledge.repoRoot': 仓库 });
    } finally {
      停止();
    }
  });

  it('同一 repoPath 一轮只探一次目录；补不出来时下一轮搜索会再推一次', async () => {
    process.env['FENG_REPO_ROOT'] = join(临时目录(), '程序', 'resources', 'app.asar');
    const 别处 = join(临时目录(), '别的项目');
    mkdirSync(别处, { recursive: true });
    const fs = 造作用域();
    let 探目录次数 = 0;
    const 原list = fs.list.bind(fs);
    fs.list = (path: string) => {
      if (正斜杠(path).endsWith('/docs/代码结构')) 探目录次数 += 1;
      return 原list(path);
    };
    const { 服务, 资料目录, patches, 停止 } = await 造插件({
      repoRoot: '',
      values: {},
      fs,
      tasks: Array.from({ length: 50 }, () => ({ repoPath: 别处 })),
    });
    try {
      await 服务.search(资料目录, 'watchAlert', 10);
      expect(patches).toEqual([]);
      // 50 件都指向同一个 repoPath：一轮内去重，只探一次目录。
      expect(探目录次数).toBe(1);
      // 补不出来不再永久记死：下一轮搜索照旧再推一次。
      await 服务.search(资料目录, 'watchAlert', 10);
      expect(patches).toEqual([]);
      expect(探目录次数).toBe(2);
    } finally {
      停止();
    }
  });
});
