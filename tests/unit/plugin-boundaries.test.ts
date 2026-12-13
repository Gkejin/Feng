import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import {
  listDirEntries as rawListDirEntries,
  readRepoFile as rawReadRepoFile,
  repoFiles,
  STAGED_ENV,
} from './helpers/repo-files';
import { lintStagedSnapshotEnv } from '../../scripts/affected-checks.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** 钩子快照读到一半的索引时，写清哪个路径读到了什么，再改读工作区，别误拦提交。 */
const snapshotFallbackMessages: string[] = [];

function fallbackFromSnapshot(label: string, error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  if (process.env[STAGED_ENV] !== '1') throw error;
  const message = '提交钩子快照读不到 ' + label + '：' + reason + '；改读工作区，避免误拦提交';
  snapshotFallbackMessages.push(message);
  console.warn(message);
  delete process.env[STAGED_ENV];
  delete process.env['GIT_INDEX_FILE'];
  repoFiles.clearCache();
}

function listDirEntries(dir: string) {
  try {
    return rawListDirEntries(dir);
  } catch (error) {
    fallbackFromSnapshot('目录 ' + dir, error);
    return rawListDirEntries(dir);
  }
}

function readRepoFile(file: string): string {
  try {
    return rawReadRepoFile(file);
  } catch (error) {
    fallbackFromSnapshot(file, error);
    return rawReadRepoFile(file);
  }
}

const PLUGINS_DIR = join(ROOT, 'plugins');
const CLIENT_LINT_FILE = join(ROOT, 'plugins/task-board/client/ui/DecisionCard.tsx');
const eslint = new ESLint({
  cwd: ROOT,
  overrideConfigFile: join(ROOT, 'config', 'eslint.config.js'),
});

async function clientBoundaryMessages(code: string) {
  const [result] = await eslint.lintText(code, { filePath: CLIENT_LINT_FILE });
  return (result?.messages ?? []).filter(
    (message) =>
      message.ruleId === 'no-restricted-syntax' || message.ruleId === 'no-restricted-properties',
  );
}

const SERVER_BASELINE: readonly string[] = [
  'plugins/dispatch/server/index.mjs -> plugins/member-feng/register.mjs',
  // 成员叫法与风成员登记：本体接线要用，拆出去的成员块（server/members-health.mjs）也要用
  'plugins/dispatch/server/members-health.mjs -> plugins/member-feng/register.mjs',
  'plugins/dispatch/server/run-commands.mjs -> plugins/groups/mentions.mjs',
  'plugins/dispatch/server/index.mjs -> plugins/task-board/state.mjs',
  'plugins/member-registry/registry.mjs -> plugins/member-claude/launch.mjs',
  'plugins/member-registry/registry.mjs -> plugins/member-codex/launch.mjs',
  // MCP 在风没开时直写任务库和知识库，经不了服务
  'plugins/dispatch/mcp/core.mjs -> plugins/task-board/center.mjs',
  // MCP 在风没开时直写任务库和知识库，经不了服务
  'plugins/dispatch/mcp/direct.mjs -> plugins/task-board/center-service.mjs',
  // MCP 在风没开时直写任务库和知识库，经不了服务
  'plugins/dispatch/mcp/knowledge-direct.mjs -> plugins/knowledge/server/knowledge-search.mjs',
  // MCP 在风没开时直写任务库和知识库，经不了服务
  'plugins/dispatch/mcp/knowledge-direct.mjs -> plugins/knowledge/server/knowledge-mcp.mjs',
];

const IMPORT_PATTERN =
  /\b(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

function specifiersOf(text: string): string[] {
  return [...text.matchAll(IMPORT_PATTERN)].map((match) => match[1] ?? match[2] ?? '');
}

function toPosix(path: string): string {
  return path.split(sep).join('/');
}

function filesUnder(dir: string, skip: readonly string[], pattern: RegExp): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    for (const entry of listDirEntries(current)) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        if (!skip.includes(entry.name)) walk(path);
      } else if (pattern.test(entry.name)) {
        out.push(path);
      }
    }
  };
  walk(dir);
  return out;
}

function pluginOf(path: string): string | null {
  const rel = toPosix(relative(PLUGINS_DIR, path));
  if (rel.startsWith('..')) return null;
  return rel.split('/')[0] ?? null;
}

describe('插件服务端不直接引用别的插件', () => {
  it('跨插件 import 不超过基线，基线里改掉的要删', () => {
    const found = new Set<string>();
    for (const entry of listDirEntries(PLUGINS_DIR)) {
      if (!entry.isDirectory() || entry.name === '__tests__') continue;
      const owner = entry.name;
      const sources = filesUnder(
        join(PLUGINS_DIR, owner),
        ['node_modules', 'dist', 'client', 'test', '__tests__'],
        /\.(?:mjs|js|ts)$/,
      ).filter((file) => !/\.test\.|\.d\.m?ts$/.test(file));
      for (const file of sources) {
        for (const specifier of specifiersOf(readRepoFile(file))) {
          if (!specifier.startsWith('.')) continue;
          const target = resolve(dirname(file), specifier);
          const targetPlugin = pluginOf(target);
          if (targetPlugin !== null && targetPlugin !== owner) {
            found.add(`${toPosix(relative(ROOT, file))} -> ${toPosix(relative(ROOT, target))}`);
          }
        }
      }
    }
    const added = [...found].filter((line) => !SERVER_BASELINE.includes(line));
    const gone = SERVER_BASELINE.filter((line) => !found.has(line));
    expect(added, '新加的跨插件 import：改成经服务或消息拿').toEqual([]);
    expect(gone, '基线里这几条已经改掉了，从 SERVER_BASELINE 删掉').toEqual([]);
  }, 120_000);
});

const UI_ALLOWED: ReadonlySet<string> = new Set(['react', '@host']);

function uiPlugins(): { readonly owner: string; readonly dir: string }[] {
  return listDirEntries(PLUGINS_DIR)
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ owner: entry.name, dir: join(PLUGINS_DIR, entry.name, 'client') }))
    .filter((plugin) => existsSync(plugin.dir));
}

/** 宿主内部、别的插件和越过本插件的相对路径都要拦；普通第三方包名放行。 */
function forbiddenBare(specifier: string, isTest: boolean): boolean {
  if (UI_ALLOWED.has(specifier) || (isTest && specifier === 'vitest')) return false;
  return (
    specifier.startsWith('@host/') ||
    specifier.startsWith('plugins/') ||
    specifier.startsWith('apps/ui/src') ||
    specifier.includes('/client/') ||
    specifier.includes('/host/kit/') ||
    specifier.includes('/components/')
  );
}

interface ClientFile {
  readonly path: string;
  readonly text: string;
}

/** 同一套判定既扫真文件，也让单测用假样例验证红绿。 */
function clientProblems(files: readonly ClientFile[]): string[] {
  const problems: string[] = [];
  for (const file of files) {
    const rel = toPosix(relative(ROOT, file.path));
    const parts = rel.split('/');
    const owner = parts[0] === 'plugins' ? parts[1] : '';
    if (owner === undefined || owner === '') continue;
    const pluginRoot = join(ROOT, 'plugins', owner);
    const isTest = file.path.includes('.test.');
    const text = file.text;
    const compact = text.replace(/\s+/g, '');
    const obfuscated =
      compact.includes('fengApp') || /['"`]personal['"`]\+['"`]Assistant['"`]/.test(compact);
    const aliased = /(?:const|let|var)[A-Za-z_$][\w$]*=(?:window|globalThis|self)[;,)]/.test(
      compact,
    );
    if (!isTest && obfuscated) {
      problems.push(`${rel} 直接用了预加载接口`);
    }
    if (!isTest && aliased) {
      problems.push(`${rel} 给全局对象起别名`);
    }
    for (const specifier of specifiersOf(text)) {
      if (specifier.startsWith('.')) {
        if (!resolve(dirname(file.path), specifier).startsWith(pluginRoot + sep)) {
          problems.push(`${rel} -> ${specifier}`);
        }
      } else if (forbiddenBare(specifier, isTest)) {
        problems.push(`${rel} -> ${specifier}`);
      }
    }
  }
  return problems;
}

function clientFiles(): ClientFile[] {
  const files: ClientFile[] = [];
  for (const plugin of uiPlugins()) {
    for (const file of filesUnder(plugin.dir, ['node_modules', 'dist'], /\.(?:ts|tsx|mjs|js)$/)) {
      files.push({ path: file, text: readRepoFile(file) });
    }
  }
  return files;
}

describe('界面插件只经宿主跟外界打交道', () => {
  it('客户端只 import 本插件文件、@host、第三方包，不碰预加载接口', () => {
    const files = clientFiles();
    expect(files.length, '一个界面插件文件都没找到，检查自己先坏了').toBeGreaterThan(0);
    expect(clientProblems(files), '别的库从 @host 拿，别的插件的东西经服务、命令、插槽拿').toEqual(
      [],
    );
  }, 120_000);

  it('故意放一个越界样例会红，拿掉样例就绿', () => {
    const ok = {
      path: join(ROOT, 'plugins/sample-plugin/client/ui/ok.ts'),
      text: "import { z } from './local';\nimport type { Dict } from '@host';\nimport { x } from 'radix-ui';\n",
    };
    const cross = {
      path: join(ROOT, 'plugins/sample-plugin/client/ui/cross.ts'),
      text: "import { x } from '../../../other-plugin/client/ui/x';\n",
    };
    const hostInternal = {
      path: join(ROOT, 'plugins/sample-plugin/client/ui/host.ts'),
      text: "import { y } from '../../../../apps/ui/src/host';\n",
    };
    const concatenated = {
      path: join(ROOT, 'plugins/sample-plugin/client/ui/concat.ts'),
      text: "const api = globalThis['personal' + 'Assistant'];\nexport default api;\n",
    };
    const aliased = {
      path: join(ROOT, 'plugins/sample-plugin/client/ui/alias.ts'),
      text: 'const hostWindow = globalThis;\nexport default hostWindow;\n',
    };
    expect(clientProblems([ok])).toEqual([]);
    const problems = clientProblems([ok, cross, hostInternal, concatenated, aliased]);
    expect(problems).toContain(
      'plugins/sample-plugin/client/ui/cross.ts -> ../../../other-plugin/client/ui/x',
    );
    expect(problems).toContain(
      'plugins/sample-plugin/client/ui/host.ts -> ../../../../apps/ui/src/host',
    );
    expect(problems).toContain('plugins/sample-plugin/client/ui/concat.ts 直接用了预加载接口');
    expect(problems).toContain('plugins/sample-plugin/client/ui/alias.ts 给全局对象起别名');
    // 拿掉样例后恢复绿。
    expect(clientProblems([ok])).toEqual([]);
  });

  it('插件 HTML 不放内联脚本，脚本只引本插件目录里的 .js', () => {
    const inline: string[] = [];
    const wrongSrc: string[] = [];
    for (const plugin of uiPlugins()) {
      for (const file of filesUnder(plugin.dir, ['node_modules', 'dist'], /\.html$/)) {
        const html = readRepoFile(file);
        if (/<script\b(?![^>]*\bsrc\s*=)[^>]*>/i.test(html)) {
          inline.push(toPosix(relative(ROOT, file)));
        }
        for (const match of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
          const src = match[1] ?? '';
          const name = src.startsWith('./') ? src.slice(2) : src;
          if (
            !/\.js$/i.test(name) ||
            name.includes('/') ||
            name.includes('\\') ||
            name.includes('?')
          ) {
            wrongSrc.push(`${toPosix(relative(ROOT, file))} -> ${src}`);
          }
        }
      }
    }
    expect(inline, '把内联脚本挪成同目录 .js，HTML 只写外链').toEqual([]);
    expect(wrongSrc, '脚本要写成本插件目录里的 .js，浏览器才跑得动').toEqual([]);
  });

  it('宿主（单测除外）不 import 插件目录；只有 discover.ts 按约定路径整批找', () => {
    // 只在 apps/ui/src 下扫 ts/tsx，不碰整库；一次读盘同时给 import 和 finder 两处用，
    // 原来每个文件读两遍，忙时 186 次同步读盘叠加 4 个 worker 会拖过 5 秒默认上限。
    const hostSources = filesUnder(
      join(ROOT, 'apps', 'ui', 'src'),
      ['node_modules'],
      /\.(?:ts|tsx)$/,
    ).map((file) => ({ file, text: readRepoFile(file) }));
    // 单测可以跨过去核对约定（比如设置表单对照设置插件的声明），只管宿主运行时代码。
    const imports = hostSources
      .filter(({ file }) => !file.includes('.test.'))
      .flatMap(({ file, text }) =>
        specifiersOf(text)
          .filter((specifier) => specifier.includes('plugins/'))
          .map((specifier) => `${toPosix(relative(ROOT, file))} -> ${specifier}`),
      );
    expect(imports).toEqual([]);
    const finders = hostSources
      .filter(({ text }) => text.includes('client/ui/index.ts'))
      .map(({ file }) => toPosix(relative(ROOT, file)));
    expect(finders).toEqual(['apps/ui/src/host/discover.ts']);
    // 扫描 93 个源文件是真读盘，几个会话一起跑时放宽到 120 秒，真卡死照样报（12-11 t2160 提交被挡）。
  }, 120_000);
});

const FORBIDDEN_CLIENT_SAMPLES = [
  ['任意对象点取预加载接口', 'api.fengApp;', 'no-restricted-syntax'],
  ['任意对象方括号取预加载接口', "api['fengApp'];", 'no-restricted-syntax'],
  ['解构预加载接口', 'const { fengApp } = api;', 'no-restricted-syntax'],
  [
    '断言后点取预加载接口',
    '(api as unknown as Record<string, unknown>).fengApp;',
    'no-restricted-syntax',
  ],
  ['window 方括号取属性', 'window[key];', 'no-restricted-syntax'],
  ['globalThis 方括号取属性', 'globalThis[key];', 'no-restricted-syntax'],
  ['self 方括号取属性', 'self[key];', 'no-restricted-syntax'],
  ['window 起别名', 'const hostWindow = window;', 'no-restricted-syntax'],
  ['globalThis 起别名', 'const hostGlobal = globalThis;', 'no-restricted-syntax'],
  ['self 起别名', 'const hostSelf = self;', 'no-restricted-syntax'],
  ['document.defaultView', 'document.defaultView;', 'no-restricted-properties'],
  ['eval', "eval('1');", 'no-restricted-syntax'],
  ['Function 调用', "Function('return 1');", 'no-restricted-syntax'],
  ['Function 构造', "new Function('return 1');", 'no-restricted-syntax'],
  ['Reflect.get(window)', "Reflect.get(window, 'x');", 'no-restricted-syntax'],
  ['Reflect.get(globalThis)', "Reflect.get(globalThis, 'x');", 'no-restricted-syntax'],
  ['Reflect.get(self)', "Reflect.get(self, 'x');", 'no-restricted-syntax'],
  [
    'getOwnPropertyDescriptor(window)',
    "Object.getOwnPropertyDescriptor(window, 'x');",
    'no-restricted-syntax',
  ],
  [
    'getOwnPropertyDescriptor(globalThis)',
    "Object.getOwnPropertyDescriptor(globalThis, 'x');",
    'no-restricted-syntax',
  ],
  [
    'getOwnPropertyDescriptor(self)',
    "Object.getOwnPropertyDescriptor(self, 'x');",
    'no-restricted-syntax',
  ],
] as const;

describe('插件客户端 lint 边界', () => {
  it.each(FORBIDDEN_CLIENT_SAMPLES)(
    '%s 是红样例',
    async (_name, code, rule) => {
      expect((await clientBoundaryMessages(code)).some((message) => message.ruleId === rule)).toBe(
        true,
      );
    },
    // ESLint 的 lintText 要加载整份 eslint 配置和类型解析器，忙机上头一例就二十多秒，给到 120 秒。
    120_000,
  );

  it('React 输入值设值那样的正当 DOM 反射可以过', async () => {
    const code = `
      const input = document.querySelector('input');
      const prototype = HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(input, 'next');
    `;
    expect(await clientBoundaryMessages(code)).toEqual([]);
  }, 120_000);

  it('决策卡现有的 React 输入值设值不触边界规则', async () => {
    const code = readRepoFile(CLIENT_LINT_FILE);
    expect(await clientBoundaryMessages(code)).toEqual([]);
  }, 120_000);

  it('快照索引坏掉时读工作区，并写明读不到哪个文件、读到了什么', () => {
    const previousSnapshot = process.env[STAGED_ENV];
    const previousIndex = process.env['GIT_INDEX_FILE'];
    const badIndex = join(ROOT, '__不存在的钩子索引__');
    Object.assign(process.env, lintStagedSnapshotEnv(process.env));
    process.env['GIT_INDEX_FILE'] = badIndex;
    repoFiles.clearCache();
    snapshotFallbackMessages.length = 0;
    try {
      expect(readRepoFile(join(ROOT, 'package.json'))).toContain('"name"');
      expect(process.env[STAGED_ENV]).toBeUndefined();
      const diagnostic = snapshotFallbackMessages.join(String.fromCharCode(10));
      expect(diagnostic).toContain('package.json');
      expect(diagnostic).toContain('暂存快照里没有文件');
    } finally {
      if (previousSnapshot === undefined) delete process.env[STAGED_ENV];
      else process.env[STAGED_ENV] = previousSnapshot;
      if (previousIndex === undefined) delete process.env['GIT_INDEX_FILE'];
      else process.env['GIT_INDEX_FILE'] = previousIndex;
      repoFiles.clearCache();
    }
  });
});
