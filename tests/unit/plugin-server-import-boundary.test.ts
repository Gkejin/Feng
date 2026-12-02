import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FORBIDDEN_PLUGIN_IMPORTS } from '../../apps/base/src/kernel/capabilities';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const pluginsRoot = join(repoRoot, 'plugins');
const forbidden = new Set<string>(FORBIDDEN_PLUGIN_IMPORTS);

/** 存量越界只在这里登记，不在这次修复；新增或行号变化都会被测试拦下。 */
const KNOWN_VIOLATIONS = new Set<string>([
  // driver.mjs 用 fs 读写/改名/删除插件数据目录里的 Marvis 自动确认进度 JSON，并创建该目录；不只是读一个文件，不能从 index.mjs 传入替代。
  'plugins/member-marvis/driver.mjs:8:node:fs',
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
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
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
  for (const plugin of readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (!plugin.isDirectory() || plugin.name === 'node_modules') {
      continue;
    }
    const pluginDir = join(pluginsRoot, plugin.name);
    for (const entry of readdirSync(pluginDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.mjs')) {
        files.push(join(pluginDir, entry.name));
      }
    }
    const serverDir = join(pluginDir, 'server');
    if (existsSync(serverDir)) {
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

describe('插件服务端导入边界', () => {
  it('插件根目录 .mjs 与 server 代码没有新增禁用模块导入', () => {
    const violations: string[] = [];
    for (const file of collectPluginServerFiles()) {
      const repoPath = toRepoPath(file);
      const text = readFileSync(file, 'utf8');
      for (const found of findForbiddenSpecifiers(text)) {
        const line = lineAt(text, found.index);
        const key = `${repoPath}:${line}:${found.specifier}`;
        if (!KNOWN_VIOLATIONS.has(key)) {
          violations.push(`${repoPath}:${line} ${found.specifier} (${found.label})`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  describe('扫描规则样本', () => {
    it.each(BLOCKED_SAMPLES)('该拦下：%s', (label, code) => {
      expect(findForbiddenSpecifiers(code).length, label).toBeGreaterThan(0);
    });

    it.each(SAFE_SAMPLES)('不该拦：%s', (code) => {
      expect(findForbiddenSpecifiers(code), code).toEqual([]);
    });
  });
});
