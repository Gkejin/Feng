/* eslint-disable @typescript-eslint/no-explicit-any */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { MEMORY_STORE_SERVICE } from '../../packages/store/src/index';

const { default: applyMemoryPlugin } = await import('../../plugins/memory/server/index.mjs');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface FakeOutcome {
  readonly exists: boolean;
  readonly listError?: { readonly code: string };
}

interface Harness {
  readonly rulesPath: string;
  command(input: Record<string, unknown>): Promise<Record<string, any>>;
}

async function harness(outcome: FakeOutcome): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'memory-rules-denied-'));
  dirs.push(root);
  const rulesPath = join(root, '受限目录');
  mkdirSync(rulesPath, { recursive: true });
  const pluginData = join(root, '插件数据');
  mkdirSync(pluginData, { recursive: true });
  const base = createPluginCapabilities('memory', {
    pluginDir: fileURLToPath(new URL('../../plugins/memory/', import.meta.url)),
    dataDir: pluginData,
  }).fs;
  // 只替换 exact 能力：readonlyAllow 收窄到配置路径的那一层才模拟 exists/list 结果。
  const fs = (scope?: {
    readonly allow?: readonly string[];
    readonly readonlyAllow?: readonly string[];
  }) => {
    const capability = base(scope);
    if (scope?.readonlyAllow?.includes(rulesPath) !== true) return capability;
    return {
      ...capability,
      exists: () => Promise.resolve(outcome.exists),
      list: (path: string) => {
        if (path === rulesPath && outcome.listError) {
          return Promise.reject(
            Object.assign(new Error(outcome.listError.code), outcome.listError),
          );
        }
        return capability.list(path);
      },
    };
  };
  const values: Record<string, unknown> = { 'memory.rulesPath': rulesPath };
  const states: Record<string, any>[] = [];
  let listener: ((payload: Record<string, unknown>) => void) | undefined;
  await applyMemoryPlugin({
    [MEMORY_STORE_SERVICE]: { list: () => [], changes: () => [], write: () => ({ ok: true }) },
    fs,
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
    rulesPath,
    async command(input) {
      const requestId = `unit-${states.length + 1}`;
      listener!({ ...input, requestId });
      for (let index = 0; index < 100; index += 1) {
        const state = states.find((item) => item['requestId'] === requestId);
        if (state !== undefined) return state;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error('没收到命令回包');
    },
  };
}

describe('记忆项目资料位置没权限时的报错', () => {
  it('exists 报 false、list 报 EACCES 时报没权限并说清位置和怎么修', async () => {
    const h = await harness({ exists: false, listError: { code: 'EACCES' } });
    const result = await h.command({ op: 'listRules' });
    expect(result).toMatchObject({ op: 'listRules', code: 'memory-rules-path-denied' });
    expect(result['error']).toContain('没有权限读这个位置');
    expect(result['error']).toContain(h.rulesPath);
    expect(result['error']).toContain('文件夹属性');
  });

  it('exists 报 false、list 报 ENOENT 时照旧报找不到', async () => {
    const h = await harness({ exists: false, listError: { code: 'ENOENT' } });
    const result = await h.command({ op: 'listRules' });
    expect(result).toMatchObject({ op: 'listRules', code: 'memory-rules-path-missing' });
    expect(result['error']).toBe('找不到这个项目资料位置');
  });

  it('exists 报 true 时不报错，照常列出规则', async () => {
    const h = await harness({ exists: true });
    const result = await h.command({ op: 'listRules' });
    expect(result['code']).toBeUndefined();
    expect(result['rules']).toEqual([]);
    expect(result['rulesPath']).toBe(h.rulesPath);
  });

  it('体检遇到没权限时报 memory-rules-path-denied，不再混成读不到', async () => {
    const h = await harness({ exists: false, listError: { code: 'EPERM' } });
    const result = await h.command({ op: 'health' });
    const health = result['health'] as { issues: Record<string, any>[] };
    const issue = health.issues.find((item) => item['code'] === 'memory-rules-path-denied');
    expect(issue).toBeDefined();
    expect(issue?.['message']).toContain('没有权限读这个位置');
    expect(issue?.['message']).toContain(h.rulesPath);
    expect(health.issues.some((item) => item['code'] === 'memory-rules-path-unreadable')).toBe(
      false,
    );
  });
});
