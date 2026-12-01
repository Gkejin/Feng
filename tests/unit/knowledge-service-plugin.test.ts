import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  vi.useRealTimers();
});

interface KnowledgeService {
  search(
    directory: string,
    question: string,
    limit?: number,
  ): Promise<{ passages: Array<{ path: string; text: string }>; semantic: unknown }>;
  passages(directory: string, question: string, limit?: number): Promise<unknown>;
  recommend(path: string, options?: Record<string, unknown>): Promise<unknown>;
  graph(directory: string): Promise<unknown>;
  images(
    directory: string,
    query: string,
    color: string,
    style: string,
    options?: Record<string, unknown>,
  ): Promise<unknown>;
  mcp(command: Record<string, unknown>): Promise<unknown>;
}

interface Applied {
  readonly dispose: () => void;
  readonly service: KnowledgeService;
}

/** 用假 ctx / resources 起插件：fs 走基座同口径的能力，设置、密钥、模型服务都是替身。 */
async function applyPlugin(knowledgeDir: string, dataDir: string): Promise<Applied> {
  const knowledgeIndexUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
  const mod = (await import(knowledgeIndexUrl)) as { default: (ctx: unknown, resources: unknown) => () => void };
  const caps = createPluginCapabilities('knowledge', { pluginDir: dataDir, dataDir });
  const provided = new Map<string, unknown>();
  const ctx = {
    fs: (scope?: { readonlyAllow?: string[] }) => caps.fs(scope ?? {}),
    'settings:service': {
      all: async () => ({ values: { 'knowledge.directory': knowledgeDir } }),
    },
    'butler:secret': {
      reveal: async () => ({ ok: true, plaintext: 'fake-key' }),
    },
    'model-services:service': {
      list: async () => ({
        services: [],
        problems: [],
        keys: {},
        butlerModel: '',
        fengModel: '',
        knowledgeModel: '',
      }),
    },
  };
  const resources = {
    dataDir,
    provide(name: string, value: unknown) {
      provided.set(name, value);
      return {
        dispose: () => {
          provided.delete(name);
        },
      };
    },
  };
  const dispose = mod.default(ctx, resources);
  const service = provided.get('service') as KnowledgeService;
  return { dispose, service };
}

describe('资料库插件服务适配层', () => {
  it('搜索笔记拿到段落结果', async () => {
    vi.useFakeTimers();
    const knowledgeDir = makeTempDir('knowledge-dir-');
    const dataDir = makeTempDir('knowledge-data-');
    mkdirSync(knowledgeDir, { recursive: true });
    writeFileSync(join(knowledgeDir, '界面.md'), '# 界面\n\n按钮怎么对齐\n');
    writeFileSync(join(knowledgeDir, '记忆.md'), '# 记忆\n\n今天做了什么\n');

    const { service } = await applyPlugin(knowledgeDir, dataDir);
    const result = await service.search(knowledgeDir, '按钮对齐', 5);

    expect(result.passages.length).toBeGreaterThan(0);
    expect(result.passages[0]?.text).toContain('按钮');
  });

  it('dispose 后定时器为 0', async () => {
    vi.useFakeTimers();
    const knowledgeDir = makeTempDir('knowledge-dir-');
    const dataDir = makeTempDir('knowledge-data-');
    mkdirSync(knowledgeDir, { recursive: true });

    const { dispose } = await applyPlugin(knowledgeDir, dataDir);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
