import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import type { FsScope, ScopedFs } from '../../apps/base/src/kernel/capabilities';

interface TemplateRecord {
  id: string;
  name: string;
  body: string;
  createdAt: number;
  updatedAt: number;
  useCount: number;
}

type Handler = (payload: Record<string, unknown>) => void | Promise<void>;
interface EmittedEvent {
  event: string;
  payload: Record<string, unknown>;
}

class FakeCtx {
  readonly listeners = new Map<string, Set<Handler>>();
  readonly events: EmittedEvent[] = [];
  readonly effects: (() => void)[] = [];
  readonly provided: Record<string, unknown> = {};
  /** 与真实插件 ctx 一致：fs 是作用域收窄后的文件接口。 */
  fs: (scope?: FsScope) => ScopedFs;

  constructor() {
    this.fs = () => {
      throw new Error('FakeCtx.fs 还没有注入，请先经 makeHarness 绑定 dataDir');
    };
  }

  on(event: string, handler: Handler): () => void {
    const set = this.listeners.get(event) ?? new Set<Handler>();
    set.add(handler);
    this.listeners.set(event, set);
    return () => {
      set.delete(handler);
      if (set.size === 0) {
        this.listeners.delete(event);
      }
    };
  }

  emit(event: string, payload: Record<string, unknown>): void {
    this.events.push({ event, payload });
    for (const handler of [...(this.listeners.get(event) ?? [])]) {
      void handler(payload);
    }
  }

  effect(run: () => (() => void) | void): void {
    const cleanup = run();
    this.effects.push(typeof cleanup === 'function' ? cleanup : () => undefined);
  }

  provide(name: string, value: unknown): () => void {
    this.provided[name] = value;
    return () => {
      delete this.provided[name];
    };
  }

  totalListeners(): number {
    let total = 0;
    for (const set of this.listeners.values()) {
      total += set.size;
    }
    return total;
  }

  disposeEffects(): void {
    for (const cleanup of this.effects.splice(0)) {
      cleanup();
    }
  }
}

interface FakeResources {
  dataDir: string;
  slot: { inject(slot: string, handler: () => void): void };
  provide(name: string, value: unknown): () => void;
}

const serverUrl = new URL('../../plugins/ui-frame/server/index.mjs', import.meta.url).href;
const templatesUrl = new URL('../../plugins/ui-frame/templates.mjs', import.meta.url).href;
const { default: applyUiFrame } = (await import(serverUrl)) as {
  default: (ctx: FakeCtx, resources: FakeResources) => Promise<void>;
};
const { TEMPLATES_FILE_NAME } = (await import(templatesUrl)) as {
  TEMPLATES_FILE_NAME: string;
};

const tempDirs: string[] = [];

function tempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'm17-ui-frame-'));
  tempDirs.push(dir);
  return dir;
}

async function makeHarness(dataDir: string) {
  const ctx = new FakeCtx();
  // 插件目录 + 临时数据目录都放进 scope，serve 里经 ctx.fs() 读写的路径都在范围内。
  const pluginDir = fileURLToPath(new URL('../../plugins/ui-frame/', import.meta.url));
  ctx.fs = createPluginCapabilities('ui-frame', { pluginDir, dataDir }).fs;
  const resources: FakeResources = {
    dataDir,
    slot: { inject: () => undefined },
    provide: (name, value) => ctx.provide(name, value),
  };
  await applyUiFrame(ctx, resources);
  return {
    ctx,
    command: async (payload: Record<string, unknown>) => {
      for (const handler of [...(ctx.listeners.get('ui-frame/command') ?? [])]) {
        await handler(payload);
      }
    },
    templateResults: () =>
      ctx.events.filter((item) => item.event === 'ui-frame/templates').map((item) => item.payload),
    overallEvents: () =>
      ctx.events
        .filter((item) => item.event === 'ui-frame/overall-status')
        .map((item) => item.payload),
  };
}

afterEach(() => {
  tempDirs.length = 0;
});

describe('M17 提示词模板库（经 ui-frame/command 取数据）', () => {
  it('建三条模板后按 / 后打的字搜：名字前缀 > 名字包含 > 正文包含，同档用得多的在前', async () => {
    const h = await makeHarness(tempDataDir());
    await h.command({ op: 'createTemplate', name: '部署清单', body: '先跑构建再发布' });
    await h.command({ op: 'createTemplate', name: '部署快查', body: '只看状态' });
    await h.command({ op: 'createTemplate', name: '审查代码', body: '部署之前看 diff' });
    const created = h.templateResults().filter((item) => item['op'] === 'createTemplate');
    expect(created).toHaveLength(3);
    const quickId = (created[1]?.['template'] as TemplateRecord).id;
    await h.command({ op: 'useTemplate', id: quickId });

    const search = (keyword: string) => h.command({ op: 'searchTemplates', keyword });
    await search('部');
    const part = h
      .templateResults()
      .filter((item) => item['op'] === 'searchTemplates')
      .at(-1);
    expect((part?.['templates'] as TemplateRecord[]).map((item) => item.name)).toEqual([
      '部署快查',
      '部署清单',
      '审查代码',
    ]);
    await search('代码');
    expect(
      (
        h
          .templateResults()
          .filter((item) => item['op'] === 'searchTemplates')
          .at(-1)?.['templates'] as TemplateRecord[]
      ).map((item) => item.name),
    ).toEqual(['审查代码']);
    await search('diff');
    expect(
      (
        h
          .templateResults()
          .filter((item) => item['op'] === 'searchTemplates')
          .at(-1)?.['templates'] as TemplateRecord[]
      ).map((item) => item.name),
    ).toEqual(['审查代码']);
    await search('清单');
    expect(
      (
        h
          .templateResults()
          .filter((item) => item['op'] === 'searchTemplates')
          .at(-1)?.['templates'] as TemplateRecord[]
      ).map((item) => item.name),
    ).toEqual(['部署清单']);
  });

  it('删掉一条后列表少一条，磁盘文件里也少一条', async () => {
    const dataDir = tempDataDir();
    const h = await makeHarness(dataDir);
    await h.command({ op: 'createTemplate', name: '其一', body: '内容一' });
    await h.command({ op: 'createTemplate', name: '其二', body: '内容二' });
    const created = h.templateResults().filter((item) => item['op'] === 'createTemplate');
    const firstId = (created[0]?.['template'] as TemplateRecord).id;

    await h.command({ op: 'deleteTemplate', id: firstId });
    const deleted = h
      .templateResults()
      .filter((item) => item['op'] === 'deleteTemplate')
      .at(-1);
    expect(deleted?.['removed']).toBe(true);

    await h.command({ op: 'listTemplates' });
    const listed = h
      .templateResults()
      .filter((item) => item['op'] === 'listTemplates')
      .at(-1);
    expect((listed?.['templates'] as TemplateRecord[]).map((item) => item.name)).toEqual(['其二']);
    const onDisk = JSON.parse(readFileSync(join(dataDir, TEMPLATES_FILE_NAME), 'utf8')) as {
      templates: TemplateRecord[];
    };
    expect(onDisk.templates.map((item) => item.name)).toEqual(['其二']);
  });

  it('文件写坏后重新读：坏文件改名留着，列表为空，返回里写明', async () => {
    const dataDir = tempDataDir();
    const h = await makeHarness(dataDir);
    await h.command({ op: 'createTemplate', name: '一条', body: '正文' });
    const path = join(dataDir, TEMPLATES_FILE_NAME);
    writeFileSync(path, '{ 这不是 JSON', 'utf8');

    await h.command({ op: 'listTemplates' });
    const listed = h
      .templateResults()
      .filter((item) => item['op'] === 'listTemplates')
      .at(-1);
    expect(listed?.['templates']).toEqual([]);
    expect(listed?.['notice']).toContain('读不出来');
    expect(listed?.['notice']).toContain('空列表');
    const kept = readdirSync(dataDir).filter((name) => name.includes('.坏-'));
    expect(kept).toHaveLength(1);
    expect(readFileSync(join(dataDir, kept[0] ?? ''), 'utf8')).toBe('{ 这不是 JSON');
  });
});

describe('M17 总体状态（命令事件取快照）', () => {
  const states = { RUNNING: '运行中', NEEDS_INPUT: '需输入', BLOCKED: '阻塞', READY: '就绪' };

  function attention(ctx: FakeCtx, memberId: string, reason: string): void {
    ctx.emit('member/attention', { type: 'member/attention', memberId, reason });
  }

  it('运行中、需输入、报错按优先级变，只在变化时发事件', async () => {
    const h = await makeHarness(tempDataDir());

    attention(h.ctx, '甲', 'running');
    expect(h.overallEvents()).toHaveLength(1);
    expect(h.overallEvents()[0]?.['status']).toBe(states.RUNNING);
    expect((h.overallEvents()[0]?.['members'] as Record<string, string[]>)[states.RUNNING]).toEqual(
      ['甲'],
    );

    attention(h.ctx, '甲', 'running');
    expect(h.overallEvents()).toHaveLength(1);

    attention(h.ctx, '乙', 'waiting_answer');
    expect(h.overallEvents()).toHaveLength(2);
    expect(h.overallEvents()[1]?.['status']).toBe(states.NEEDS_INPUT);
    expect(
      (h.overallEvents()[1]?.['members'] as Record<string, string[]>)[states.NEEDS_INPUT],
    ).toEqual(['乙']);

    attention(h.ctx, '乙', 'completed');
    attention(h.ctx, '丙', 'error');
    expect(h.overallEvents()).toHaveLength(4);
    expect(h.overallEvents()[3]?.['status']).toBe(states.BLOCKED);
    expect((h.overallEvents()[3]?.['members'] as Record<string, string[]>)[states.BLOCKED]).toEqual(
      ['丙'],
    );

    attention(h.ctx, '丙', 'completed');
    expect(h.overallEvents()).toHaveLength(5);
    expect(h.overallEvents()[4]?.['status']).toBe(states.RUNNING);

    attention(h.ctx, '甲', 'completed');
    expect(h.overallEvents()).toHaveLength(6);
    expect(h.overallEvents()[5]?.['status']).toBe(states.READY);
  });

  it('overallStatus 命令回当前状态', async () => {
    const h = await makeHarness(tempDataDir());
    attention(h.ctx, '甲', 'running');
    const before = h.overallEvents().length;
    await h.command({ op: 'overallStatus' });
    expect(h.overallEvents()).toHaveLength(before + 1);
    const last = h.overallEvents().at(-1);
    expect(last?.['status']).toBe(states.RUNNING);
    expect((last?.['members'] as Record<string, string[]>)[states.RUNNING]).toEqual(['甲']);
  });

  it('卸载后监听回到 0，再发事件状态不再变也不再发', async () => {
    const h = await makeHarness(tempDataDir());
    expect(h.ctx.totalListeners()).toBeGreaterThan(0);

    attention(h.ctx, '甲', 'running');
    const before = h.overallEvents().length;

    h.ctx.disposeEffects();
    expect(h.ctx.totalListeners()).toBe(0);

    attention(h.ctx, '乙', 'waiting_approval');
    h.ctx.emit('member/activity', { memberId: '乙', active: true });
    await h.command({ op: 'overallStatus' });
    expect(h.overallEvents()).toHaveLength(before);
  });
});
