/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/dot-notation */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { MEMORY_STORE_SERVICE } from '../../packages/store/src/index';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

const { default: applyMemoryPlugin } = await import('../../plugins/memory/server/index.mjs');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface RuleEntry {
  readonly name: string;
  readonly path: string;
  readonly description: string;
  readonly isCore: boolean;
}

interface Harness {
  readonly home: string;
  listRules(): Promise<Record<string, any>>;
}

/** 设置里的 memory.rulesPath 指向记忆文件夹本身（本机就是这样），不是某一份文件。 */
async function harness(files: Readonly<Record<string, string>>): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'memory-core-path-'));
  dirs.push(root);
  const home = join(root, '我的');
  mkdirSync(home, { recursive: true });
  for (const [relative, text] of Object.entries(files)) {
    const parts = relative.split('/');
    if (parts.length > 1) mkdirSync(join(home, ...parts.slice(0, -1)), { recursive: true });
    writeFileSync(join(home, ...parts), text, 'utf8');
  }
  const pluginData = join(root, '插件数据', 'memory');
  mkdirSync(pluginData, { recursive: true });
  const values: Record<string, unknown> = { 'memory.rulesPath': home };
  const states: Record<string, any>[] = [];
  let listener: ((payload: Record<string, unknown>) => void) | undefined;
  await applyMemoryPlugin({
    [MEMORY_STORE_SERVICE]: { list: () => [], changes: () => [], write: () => ({ ok: true }) },
    fs: createPluginCapabilities('memory', {
      pluginDir: fileURLToPath(new URL('../../plugins/memory/', import.meta.url)),
      dataDir: pluginData,
    }).fs,
    'settings:service': { all: () => ({ values }) },
    on: (_type: string, handler: (payload: Record<string, unknown>) => void) => {
      listener = handler;
      return () => undefined;
    },
    effect: (register: () => () => void) => register(),
    emit: (_type: string, payload: { state: Record<string, unknown> }) => {
      states.push(payload.state);
    },
  });
  return {
    home,
    async listRules() {
      const requestId = `unit-${states.length + 1}`;
      listener!({ op: 'listRules', requestId });
      for (let index = 0; index < 100; index += 1) {
        const state = states.find((item) => item['requestId'] === requestId);
        if (state !== undefined) return state;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error('没收到命令回包');
    },
  };
}

describe('核心记忆挪进「记忆」以后照认', () => {
  it('记忆/通用记忆.md 排最前，列表项带 isCore', async () => {
    const h = await harness({
      '记忆/通用记忆.md': '# 通用记忆\n\n挪进来的核心记忆。\n',
      '记忆/交付核验.md': '# 交付核验\n\n交付前逐项过。\n',
      '规则.md': '# 写作口径\n\n统一使用 kebab-case。\n',
    });
    const listed = await h.listRules();
    expect(listed['code']).toBeUndefined();
    const rules = listed['rules'] as RuleEntry[];
    expect(rules.map((rule) => rule.name)).toEqual([
      '记忆/通用记忆.md',
      '规则.md',
      '记忆/交付核验.md',
    ]);
    expect(rules[0]!.isCore).toBe(true);
    expect(rules[0]!.path).toBe(join(h.home, '记忆', '通用记忆.md'));
    expect(rules[0]!.description).toBe('通用记忆');
    expect(rules.filter((rule) => rule.isCore)).toHaveLength(1);
  });

  it('只有最外层有核心记忆：照旧排最前、标 isCore', async () => {
    const h = await harness({
      '通用记忆.md': '# 通用记忆\n\n还留在最外层。\n',
      '规则.md': '# 写作口径\n',
      '记忆/交付核验.md': '# 交付核验\n',
    });
    const rules = (await h.listRules())['rules'] as RuleEntry[];
    expect(rules.map((rule) => rule.name)).toEqual(['通用记忆.md', '规则.md', '记忆/交付核验.md']);
    expect(rules[0]!.isCore).toBe(true);
    expect(rules[1]!.isCore).toBe(false);
    expect(rules[2]!.isCore).toBe(false);
  });

  it('两个位置都有：先认「记忆」里的那份，最外层那份不再标核心', async () => {
    const h = await harness({
      '记忆/通用记忆.md': '# 通用记忆\n\n新位置。\n',
      '通用记忆.md': '# 通用记忆\n\n旧位置。\n',
      '规则.md': '# 写作口径\n',
    });
    const rules = (await h.listRules())['rules'] as RuleEntry[];
    expect(rules[0]!.name).toBe('记忆/通用记忆.md');
    expect(rules[0]!.isCore).toBe(true);
    const outer = rules.find((rule) => rule.name === '通用记忆.md');
    expect(outer?.isCore).toBe(false);
    expect(rules.filter((rule) => rule.isCore)).toHaveLength(1);
  });

  it('两处都没有核心记忆：一份都不标 isCore，别的规则照列', async () => {
    const h = await harness({ '规则.md': '# 写作口径\n', '记忆/交付核验.md': '# 交付核验\n' });
    const rules = (await h.listRules())['rules'] as RuleEntry[];
    expect(rules.map((rule) => rule.name)).toEqual(['规则.md', '记忆/交付核验.md']);
    expect(rules.every((rule) => rule.isCore === false)).toBe(true);
  });
});
