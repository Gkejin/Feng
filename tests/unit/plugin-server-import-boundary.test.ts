import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  dirExists as rawDirExists,
  listDirEntries as rawListDirEntries,
  readRepoFile as rawReadRepoFile,
  repoFiles,
  STAGED_ENV,
} from './helpers/repo-files';
import { lintStagedSnapshotEnv } from '../../scripts/affected-checks.mjs';
import { FORBIDDEN_PLUGIN_IMPORTS } from '../../apps/base/src/kernel/capabilities';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const pluginsRoot = join(repoRoot, 'plugins');

/** 钩子快照读到一半的索引时，写清哪个路径读到了什么，再改读工作区，别误拦提交。 */
const snapshotFallbackMessages: string[] = [];

/** 扫一遍插件服务端的结果留着给两例对照用，别各扫一遍整棵插件树。 */
let violationKeysCache: { readonly keys: Set<string>; readonly violations: string[] } | null = null;

function fallbackFromSnapshot(label: string, error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  if (process.env[STAGED_ENV] !== '1') throw error;
  const message = '提交钩子快照读不到 ' + label + '：' + reason + '；改读工作区，避免误拦提交';
  snapshotFallbackMessages.push(message);
  console.warn(message);
  delete process.env[STAGED_ENV];
  delete process.env['GIT_INDEX_FILE'];
  repoFiles.clearCache();
  violationKeysCache = null;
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

function dirExists(dir: string): boolean {
  try {
    return rawDirExists(dir);
  } catch (error) {
    fallbackFromSnapshot('目录 ' + dir, error);
    return rawDirExists(dir);
  }
}

const forbidden = new Set<string>(FORBIDDEN_PLUGIN_IMPORTS);

/** 存量越界只在这里登记，不在这次修复；新增或行号变化都会被测试拦下。 */
const KNOWN_VIOLATIONS = new Set<string>([
  // driver.mjs 用 fs 读写/改名/删除插件数据目录里的 Marvis 自动确认进度 JSON，并创建该目录；不只是读一个文件，不能从 index.mjs 传入替代。
  'plugins/member-marvis/driver.mjs:8:node:fs',
  // 读的是用户自己的登录文件：%USERPROFILE%/.claude/.claude.json、.codex/auth.json、
  // %APPDATA%/antigravity/app_storage.json、Marvis 的账号目录名，全在插件 scope（私有目录、插件目录、白名单）之外，
  // ctx.fs 只放行 scope 内路径，读不到这些文件；而且 currentAccount 是同步函数，外壳 apps/shell/main.ts
  // 也直接 import 这份模块按同步调用，单靠派活插件入口 index.mjs 传入能力替代不了。
  'plugins/dispatch/quota-account.mjs:15:node:fs',
  // 读写插件数据目录里的「额度窗口.json」：先写临时文件再改名，读坏了当空；load/save/merge 与
  // createQuotaWindows 全是同步 API，派活插件入口和外壳 main.ts 都在同步路径上调它，
  // 而 ctx.fs 的方法全是异步，改成注入要同时改这两处调用方，不在本件范围。
  'plugins/dispatch/quota-windows.mjs:14:node:fs',
  // 模块加载时（插件 ctx 还没建）就用 existsSync 判 <插件根>/member-claude/agent/acp-agent.mjs 在不在，
  // 定下 ACP_AGENT_ENTRY 指打包版还是源码版；member-registry 插件和单测也直接 import 这个常量，
  // 属于装载前就要用，拿不到 ctx，不能从 index.mjs 传入替代。
  'plugins/member-claude/launch.mjs:13:node:fs',
  // 同 member-claude：模块加载时用 existsSync 定 ACP_AGENT_ENTRY（打包版插件根优先，否则源码相对路径），
  // member-feng/register.mjs 与单测都在装载前直接 import 这个常量，拿不到 ctx。
  'plugins/member-feng/launch.mjs:7:node:fs',
]);

interface SpecifierPattern {
  readonly label: string;
  readonly regex: RegExp;
}

/**
 * 静态/动态导入与 CommonJS require 照旧；另外补认绕开 import 字面量、靠运行时拿内建模块的写法：
 * `process.getBuiltinModule(...)`、可选链形式、`process.binding(...)`。
 * specifier 同时接受 `node:` 前缀与裸名（禁用到 FORBIDDEN_PLUGIN_IMPORTS 里的两种写法）。
 */
const SPECIFIER_PATTERNS: readonly SpecifierPattern[] = [
  { label: 'import from', regex: /\bfrom\s*['"]([^'"]+)['"]/g },
  { label: 'bare import', regex: /\bimport\s*['"]([^'"]+)['"]/g },
  { label: 'dynamic import', regex: /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g },
  { label: 'require', regex: /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g },
  {
    label: 'getBuiltinModule',
    regex: /\bgetBuiltinModule\s*\??\.?\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  },
  {
    label: 'process.binding',
    regex: /\bprocess\s*\.\s*binding\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  },
];

type CharKind = 'code' | 'string' | 'comment';

/** 把字符串字面量与注释标出来，示例文本里出现的关键字不能当成真实调用。 */
function maskNonCode(text: string): CharKind[] {
  const kinds: CharKind[] = Array.from({ length: text.length }, () => 'code');
  let index = 0;
  while (index < text.length) {
    const ch = text.charAt(index);
    const next = text.charAt(index + 1);
    if (ch === '/' && next === '/') {
      while (index < text.length && text.charAt(index) !== '\n') {
        kinds[index] = 'comment';
        index += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      kinds[index] = 'comment';
      kinds[index + 1] = 'comment';
      index += 2;
      while (
        index < text.length &&
        !(text.charAt(index) === '*' && text.charAt(index + 1) === '/')
      ) {
        kinds[index] = 'comment';
        index += 1;
      }
      if (index < text.length) {
        kinds[index] = 'comment';
        kinds[index + 1] = 'comment';
        index += 2;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      kinds[index] = 'string';
      index += 1;
      while (index < text.length) {
        const current = text.charAt(index);
        if (current === '\\') {
          kinds[index] = 'string';
          if (index + 1 < text.length) {
            kinds[index + 1] = 'string';
            index += 2;
          } else {
            index += 1;
          }
          continue;
        }
        kinds[index] = 'string';
        if (current === quote) {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }
    index += 1;
  }
  return kinds;
}

interface FoundSpecifier {
  readonly index: number;
  readonly specifier: string;
  readonly label: string;
}

/** 在源码文本里找禁用模块引用；只有调用表达式本身落在代码区（非字符串/注释）才算。 */
function findForbiddenSpecifiers(text: string): FoundSpecifier[] {
  const kinds = maskNonCode(text);
  const found: FoundSpecifier[] = [];
  for (const { regex, label } of SPECIFIER_PATTERNS) {
    for (const match of text.matchAll(regex)) {
      const index = match.index ?? 0;
      if (kinds[index] !== 'code') {
        continue;
      }
      const specifier = match[1] ?? '';
      if (forbidden.has(specifier)) {
        found.push({ index, specifier, label });
      }
    }
  }
  return found;
}

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let position = 0; position < index; position += 1) {
    if (text.charAt(position) === '\n') {
      line += 1;
    }
  }
  return line;
}

function toRepoPath(file: string): string {
  return relative(repoRoot, file).split(sep).join('/');
}

function listFiles(dir: string, extensions: readonly string[]): string[] {
  const found: string[] = [];
  for (const entry of listDirEntries(dir)) {
    if (entry.name === 'node_modules') {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...listFiles(full, extensions));
      continue;
    }
    if (entry.isFile() && extensions.some((extension) => entry.name.endsWith(extension))) {
      found.push(full);
    }
  }
  return found;
}

function collectPluginServerFiles(): string[] {
  const files: string[] = [];
  for (const plugin of listDirEntries(pluginsRoot)) {
    if (!plugin.isDirectory() || plugin.name === 'node_modules') {
      continue;
    }
    const pluginDir = join(pluginsRoot, plugin.name);
    for (const entry of listDirEntries(pluginDir)) {
      if (entry.isFile() && entry.name.endsWith('.mjs')) {
        files.push(join(pluginDir, entry.name));
      }
    }
    const serverDir = join(pluginDir, 'server');
    if (dirExists(serverDir)) {
      files.push(...listFiles(serverDir, ['.mjs', '.ts', '.mts', '.cts']));
    }
  }
  return files;
}

const BLOCKED_SAMPLES: readonly (readonly [string, string])[] = [
  ['getBuiltinModule', `const fs = process.getBuiltinModule('node:fs');`],
  ['getBuiltinModule（可选链）', `const fs = process.getBuiltinModule?.('node:fs');`],
  [
    'createRequire 后 require 裸名',
    `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const fs = require('fs');`,
  ],
  ["require('node:child_process')", `const cp = require('node:child_process');`],
  ["require('child_process') 裸名", `const cp = require('child_process');`],
  ['动态 import', `const fs = await import('node:fs');`],
  ['process.binding', `const fs = process.binding('fs');`],
];

const SAFE_SAMPLES: readonly string[] = [
  `const hint = "process.getBuiltinModule('node:fs')";`,
  `const hint = "const fs = require('fs') 是越界";`,
  `const hint = "await import('node:fs') 被禁用";`,
  `const hint = "process.binding('fs') 不能用";`,
  `// const fs = process.getBuiltinModule('node:fs');`,
  `// const cp = require('node:child_process');`,
  `/* await import('node:fs') */`,
  `/* process.binding('fs') */ const ok = 1;`,
];

/** 扫一遍插件服务端，把命中的越界按「路径:行号:模块名」收成集合；登记表与实际代码的对照都用它。 */
function collectViolationKeys(): { readonly keys: Set<string>; readonly violations: string[] } {
  if (violationKeysCache !== null) return violationKeysCache;
  const keys = new Set<string>();
  const violations: string[] = [];
  for (const file of collectPluginServerFiles()) {
    const repoPath = toRepoPath(file);
    const text = readRepoFile(file);
    for (const found of findForbiddenSpecifiers(text)) {
      const line = lineAt(text, found.index);
      const key = `${repoPath}:${line}:${found.specifier}`;
      keys.add(key);
      if (!KNOWN_VIOLATIONS.has(key)) {
        violations.push(`${repoPath}:${line} ${found.specifier} (${found.label})`);
      }
    }
  }
  violationKeysCache = { keys, violations };
  return violationKeysCache;
}

describe('插件服务端导入边界', () => {
  it('插件根目录 .mjs 与 server 代码没有新增禁用模块导入', () => {
    expect(collectViolationKeys().violations).toEqual([]);
  }, 120_000);

  it('登记表里的每一条都还对应真实越界：修好一处要顺手删登记，行号变了要重新登记', () => {
    const { keys } = collectViolationKeys();
    expect([...KNOWN_VIOLATIONS].filter((key) => !keys.has(key))).toEqual([]);
  }, 120_000);

  describe('扫描规则样本', () => {
    it.each(BLOCKED_SAMPLES)('该拦下：%s', (label, code) => {
      expect(findForbiddenSpecifiers(code).length, label).toBeGreaterThan(0);
    });

    it.each(SAFE_SAMPLES)('不该拦：%s', (code) => {
      expect(findForbiddenSpecifiers(code), code).toEqual([]);
    });
  });

  it('快照索引坏掉时读工作区，并写明读不到哪个文件、读到了什么', () => {
    const previousSnapshot = process.env[STAGED_ENV];
    const previousIndex = process.env['GIT_INDEX_FILE'];
    const badIndex = join(repoRoot, '__不存在的钩子索引__');
    Object.assign(process.env, lintStagedSnapshotEnv(process.env));
    process.env['GIT_INDEX_FILE'] = badIndex;
    repoFiles.clearCache();
    snapshotFallbackMessages.length = 0;
    try {
      expect(readRepoFile(join(repoRoot, 'package.json'))).toContain('"name"');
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
