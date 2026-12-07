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
    options?: Record<string, unknown>,
  ): Promise<{ passages: { path: string; text: string }[]; semantic: unknown }>;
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
  ask(question: string, passages: { text: string }[]): Promise<unknown>;
}

interface Applied {
  readonly dispose: () => void;
  readonly service: KnowledgeService;
  readonly states: { event: string; payload: Record<string, unknown> }[];
}

type AskHost = (op: string, args: Record<string, unknown>) => Promise<unknown>;
type CommandListener = (payload: Record<string, unknown>) => Promise<unknown>;

interface ApplyOptions {
  readonly askHost?: AskHost;
  readonly onCommand?: (listener: CommandListener) => void;
}

/** 用假 ctx / resources 起插件：fs 走基座同口径的能力，设置、密钥、模型服务都是替身。 */
async function applyPlugin(
  knowledgeDir: string,
  dataDir: string,
  options: ApplyOptions = {},
): Promise<Applied> {
  const knowledgeIndexUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url)
    .href;
  const mod = (await import(knowledgeIndexUrl)) as {
    default: (ctx: unknown, resources: unknown) => () => void;
  };
  const caps = createPluginCapabilities('knowledge', { pluginDir: dataDir, dataDir });
  const provided = new Map<string, unknown>();
  const states: { event: string; payload: Record<string, unknown> }[] = [];
  const ctx = {
    fs: (scope?: { readonlyAllow?: string[] }) => caps.fs(scope ?? {}),
    on(event: string, listener: CommandListener) {
      if (event === 'knowledge/command') options.onCommand?.(listener);
      return () => undefined;
    },
    emit(event: string, payload: Record<string, unknown>) {
      states.push({ event, payload });
    },
    'settings:service': {
      all: () => Promise.resolve({ values: { 'knowledge.directory': knowledgeDir } }),
    },
    'butler:secret': {
      reveal: () => Promise.resolve({ ok: true, plaintext: 'fake-key' }),
    },
    'model-services:service': {
      list: () =>
        Promise.resolve({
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
    ...(options.askHost === undefined ? {} : { askHost: options.askHost }),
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
  return { dispose, service, states };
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

  /** 经命令通道跑一次 images，模拟外壳转交看图片请求。 */
  async function runImagesCommand(
    knowledgeDir: string,
    dataDir: string,
    askHost: AskHost,
  ): Promise<{
    state: Record<string, unknown>;
    calls: { op: string; args: Record<string, unknown> }[];
  }> {
    vi.useFakeTimers();
    let listener: CommandListener | undefined;
    const calls: { op: string; args: Record<string, unknown> }[] = [];
    const { states, dispose } = await applyPlugin(knowledgeDir, dataDir, {
      askHost: async (op, args) => {
        calls.push({ op, args });
        return askHost(op, args);
      },
      onCommand: (captured) => {
        listener = captured;
      },
    });
    try {
      expect(listener).toBeTypeOf('function');
      const state = (await listener!({ op: 'images', directory: knowledgeDir })) as Record<
        string,
        unknown
      >;
      expect(states.some((row) => row.event === 'knowledge/state')).toBe(true);
      return { state, calls };
    } finally {
      dispose();
    }
  }

  it('看图片经 askHost 代办拿到宽高主色', async () => {
    const knowledgeDir = makeTempDir('knowledge-dir-');
    const dataDir = makeTempDir('knowledge-data-');
    mkdirSync(knowledgeDir, { recursive: true });
    writeFileSync(join(knowledgeDir, '画面.png'), Buffer.from([1, 2, 3, 4]));

    const { state, calls } = await runImagesCommand(knowledgeDir, dataDir, () =>
      Promise.resolve({
        width: 640,
        height: 480,
        color: 'blue',
        style: '柔和',
        thumbnail: 'data:image/png;base64,YWJj',
      }),
    );

    expect(state['ok']).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.op).toBe('analyzeImage');
    expect(typeof calls[0]?.args['data']).toBe('string');
    const images = state['result'] as Record<string, unknown>[];
    expect(images).toHaveLength(1);
    expect(images[0]?.['name']).toBe('画面.png');
    expect(images[0]?.['width']).toBe(640);
    expect(images[0]?.['height']).toBe(480);
    expect(images[0]?.['color']).toBe('blue');
    expect(images[0]?.['style']).toBe('柔和');
  });

  it('askHost 分析失败时图片照样列出只是没有分析字段', async () => {
    const knowledgeDir = makeTempDir('knowledge-dir-');
    const dataDir = makeTempDir('knowledge-data-');
    mkdirSync(knowledgeDir, { recursive: true });
    writeFileSync(join(knowledgeDir, '画面.png'), Buffer.from([1, 2, 3, 4]));

    const { state } = await runImagesCommand(knowledgeDir, dataDir, () =>
      Promise.reject(new Error('本体没办成')),
    );

    expect(state['ok']).toBe(true);
    const images = state['result'] as Record<string, unknown>[];
    expect(images).toHaveLength(1);
    expect(images[0]?.['name']).toBe('画面.png');
    expect(images[0]?.['width']).toBeUndefined();
    expect(images[0]?.['height']).toBeUndefined();
    expect(images[0]?.['color']).toBeUndefined();
  });

  it('没配主力对话模型时 ask 直说原因，search 带 smart 也照常按字面返回', async () => {
    const knowledgeDir = makeTempDir('knowledge-dir-');
    const dataDir = makeTempDir('knowledge-data-');
    mkdirSync(knowledgeDir, { recursive: true });
    writeFileSync(join(knowledgeDir, '界面.md'), '# 界面\n\n按钮左对齐\n');
    const { service } = await applyPlugin(knowledgeDir, dataDir);
    const answer = await service.ask('按钮怎么对齐', [{ text: '按钮左对齐' }]);
    expect(answer).toMatchObject({ ok: false });
    expect(String((answer as { reason?: string }).reason)).toContain('主力对话模型');
    const found = await service.search(knowledgeDir, '按钮怎么对齐', 5, { smart: true });
    expect(found.passages.length).toBeGreaterThan(0);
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
