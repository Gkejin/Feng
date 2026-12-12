import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
} from '../../packages/agent-core/node_modules/@earendil-works/pi-ai/dist/index.js';
import { DISABLED_PLUGINS_SETTING_KEY } from '../../plugins/butler/allowlist.mjs';
import { createButlerRuntime } from '../../plugins/butler/server/index.mjs';

type FakeMessage = Omit<AssistantMessage, 'stopReason'> & {
  stopReason: 'stop' | 'toolUse';
};

type Runtime = ReturnType<typeof createButlerRuntime>;

interface ToolResult {
  content: readonly { type: string; text?: string }[];
  details?: unknown;
  isError?: boolean;
}

interface PendingCard {
  toolId: string;
  summary: string;
  settings: { key: string; oldValue: unknown; newValue: unknown }[];
}

interface RuntimeState {
  pendingConfirmation: PendingCard | null;
  pluginToggles: Record<string, boolean>;
  lastResult: string;
  lastError: string;
}

function assistantMessage(overrides: Partial<FakeMessage> = {}): FakeMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: 'done' }],
    api: 'openai-completions',
    provider: 'fake-local',
    model: 'fake-model',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
    ...overrides,
  };
}

function streamOf(final: FakeMessage): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: 'start', partial: assistantMessage({ content: [] }) });
    stream.push({ type: 'done', reason: final.stopReason, message: final });
  });
  return stream;
}

function toolCallMessage(
  name: string,
  args: Record<string, string | number | boolean>,
): FakeMessage {
  return assistantMessage({
    content: [{ type: 'toolCall', id: `call-${name}`, name, arguments: args }],
    stopReason: 'toolUse',
  });
}

function createCtx(withOn = false) {
  const listeners = new Map<string, ((payload: unknown) => void)[]>();
  const ctx: Record<string, unknown> = {
    emit: vi.fn(),
  };
  if (withOn) {
    ctx['on'] = vi.fn((event: string, listener: (payload: unknown) => void) => {
      const current = listeners.get(event) ?? [];
      current.push(listener);
      listeners.set(event, current);
      return () =>
        listeners.set(
          event,
          current.filter((item) => item !== listener),
        );
    });
  }
  return { ctx, listeners };
}

function tool(runtime: Runtime, name: string) {
  const found = runtime.tools.find((item) => item.name === name);
  if (found === undefined) {
    throw new Error(`工具 ${name} 不在清单里`);
  }
  return found;
}

function resultText(result: ToolResult): string {
  return result.content.map((part) => part.text ?? '').join('\n');
}

function resultDetails(result: ToolResult): Record<string, unknown> {
  return result.details === undefined ? {} : (result.details as Record<string, unknown>);
}

function stateOf(runtime: Runtime): RuntimeState {
  return runtime.state as unknown as RuntimeState;
}

async function settle() {
  for (let index = 0; index < 20; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

const logDataDir = join(process.cwd(), '运行数据', '缓存', '插件数据', 'butler');

describe('GJ3 工具接真实服务', () => {
  it('BUTLER-001 有文件能力时读最新日志末尾，并遮掉令牌', async () => {
    const readText = vi.fn(() => '第一行\n第二行\nsk-abcdefghijklmn\n');
    const list = vi.fn(() => ['2026-11-21-1.log', '2026-11-21-2.log']);
    const fs = vi.fn((scope: unknown) => {
      expect(scope).toMatchObject({ allow: [expect.stringContaining('日志')] });
      return { list, readText };
    });
    const runtime = createButlerRuntime({ fs }, { dataDir: logDataDir });

    const result = await tool(runtime, 'BUTLER-001').execute('call-log', {});

    expect(result.isError).not.toBe(true);
    expect(resultDetails(result)['file']).toBe('2026-11-21-2.log');
    expect(resultDetails(result)['lines']).toBe(4);
    expect(resultText(result)).toContain('最新日志文件');
    expect(resultText(result)).not.toContain('sk-abcdefghijklmn');
    expect(resultText(result)).toContain('[REDACTED]');
    runtime.dispose();
  });

  it('BUTLER-001 打包版把插件数据放在「设置」下时也能定位到「缓存/日志」', async () => {
    // 真实数据文件夹布局：数据\设置\插件数据\butler，日志在 数据\缓存\日志。
    const settingsDataDir = join(process.cwd(), '运行数据', '设置', '插件数据', 'butler');
    const list = vi.fn(() => ['2026-12-12.log']);
    const readText = vi.fn(() => '一行\n两行\n');
    const fs = vi.fn((scope: unknown) => {
      expect(scope).toMatchObject({ allow: [expect.stringContaining(join('缓存', '日志'))] });
      return { list, readText };
    });
    const runtime = createButlerRuntime({ fs }, { dataDir: settingsDataDir });

    const result = await tool(runtime, 'BUTLER-001').execute('call-log', {});

    expect(result.isError).not.toBe(true);
    expect(resultDetails(result)['file']).toBe('2026-12-12.log');
    runtime.dispose();
  });

  it('BUTLER-001 按改动时刻挑最新：今天的中文名日志压过前几天的英文名日志', async () => {
    const dataDir = join(process.cwd(), '运行数据', '设置', '插件数据', 'butler');
    const list = vi.fn(() => ['gemini-2026-12-09.log', '基座-2026-12-12.log']);
    const readText = vi.fn((path: string) =>
      String(path).includes('基座') ? '今天的日志\n' : '前几天的旧日志\n',
    );
    const modifiedAt = vi.fn((path: string) =>
      String(path).includes('基座') ? 1_797_066_172_000 : 1_796_800_000_000,
    );
    const fs = vi.fn(() => ({ list, readText, modifiedAt }));
    const runtime = createButlerRuntime({ fs }, { dataDir });

    const result = await tool(runtime, 'BUTLER-001').execute('call-log-newest', {});

    expect(result.isError).not.toBe(true);
    expect(resultDetails(result)['file']).toBe('基座-2026-12-12.log');
    runtime.dispose();
  });

  it('BUTLER-001 缺文件能力时返回中文原因', async () => {
    const runtime = createButlerRuntime({}, { dataDir: logDataDir });
    const result = await tool(runtime, 'BUTLER-001').execute('call-log', {});
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('ctx.fs 不可用');
    runtime.dispose();
  });

  it('BUTLER-002 有 health:report 时跑体检并返回摘要', async () => {
    const report = {
      checkedAt: '2026-11-21T00:00:00.000Z',
      rows: [{ id: 'git', label: 'Git', status: '正常', line: 'Git：正常' }],
      skipped: [],
    };
    const runHealthCheck = vi.fn(() => report);
    const ctx = {
      reflect: { get: vi.fn(() => ({ runHealthCheck })) },
    };
    const runtime = createButlerRuntime(ctx);

    const result = await tool(runtime, 'BUTLER-002').execute('call-health', {});

    expect(runHealthCheck).toHaveBeenCalledOnce();
    expect(resultText(result)).toContain('体检完成');
    expect(resultText(result)).toContain('Git：正常');
    runtime.dispose();
  });

  it('BUTLER-002 缺 health:report 时返回中文原因', async () => {
    const runtime = createButlerRuntime({ reflect: { get: vi.fn(() => null) } });
    const result = await tool(runtime, 'BUTLER-002').execute('call-health', {});
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('health:report 不可用');
    runtime.dispose();
  });

  it('BUTLER-003 有 acp/traffic 事件时只读最近 50 条', async () => {
    const { ctx, listeners } = createCtx(true);
    const runtime = createButlerRuntime(ctx);
    const frames = Array.from({ length: 60 }, (_, index) => ({ frame: { seq: index + 1 } }));
    for (const frame of frames) {
      for (const listener of listeners.get('acp/traffic') ?? []) {
        listener(frame);
      }
    }

    const result = await tool(runtime, 'BUTLER-003').execute('call-traffic', {});

    expect(resultDetails(result)['count']).toBe(50);
    expect(resultText(result)).toContain('"seq":11');
    expect(resultText(result)).not.toContain('"seq":1,');
    runtime.dispose();
  });

  it('BUTLER-003 缺事件订阅时返回中文原因', async () => {
    const runtime = createButlerRuntime({});
    const result = await tool(runtime, 'BUTLER-003').execute('call-traffic', {});
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('ACP 流量事件订阅不可用');
    runtime.dispose();
  });

  it('BUTLER-004 有 settings:service 时读清单内设置', async () => {
    const settings = { get: vi.fn((key: string) => (key === 'theme' ? 'dark' : undefined)) };
    const runtime = createButlerRuntime({ 'settings:service': settings });

    const result = await tool(runtime, 'BUTLER-004').execute('call-setting', { key: 'theme' });

    expect(settings.get).toHaveBeenCalledWith('theme');
    expect(resultDetails(result)['value']).toBe('dark');
    expect(resultText(result)).toContain('theme');
    runtime.dispose();
  });

  it('BUTLER-004 缺 settings:service 时返回中文原因', async () => {
    const runtime = createButlerRuntime({});
    const result = await tool(runtime, 'BUTLER-004').execute('call-setting', { key: 'theme' });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('settings:service 不可用');
    runtime.dispose();
  });
});

describe('GJ5 插件开关确认', () => {
  function settingsService() {
    const values: Record<string, unknown> = { [DISABLED_PLUGINS_SETTING_KEY]: [] };
    return {
      values,
      get: vi.fn((key: string) => values[key]),
      set: vi.fn((key: string, value: unknown) => {
        values[key] = value;
        return { applied: true };
      }),
    };
  }

  function runtimeWithToggle(settings: ReturnType<typeof settingsService>) {
    const { ctx } = createCtx(true);
    Object.assign(ctx, { 'settings:service': settings });
    let calls = 0;
    return createButlerRuntime(ctx, {
      'settings:service': settings,
      butlerStreamFn: () => {
        calls += 1;
        return calls === 1
          ? streamOf(toolCallMessage('BUTLER-006', { pluginId: 'dispatch-rules', enabled: false }))
          : streamOf(assistantMessage());
      },
    });
  }

  it('确认后写进停用清单，并写明立即生效', async () => {
    const settings = settingsService();
    const runtime = runtimeWithToggle(settings);

    await runtime.handleCommand({ op: 'ask', question: '关闭派活规则插件' });
    await settle();
    expect(stateOf(runtime).pendingConfirmation?.toolId).toBe('BUTLER-006');
    expect(stateOf(runtime).pendingConfirmation?.summary).toContain('立即生效');

    await runtime.handleCommand({ op: 'confirm' });

    expect(settings.get).toHaveBeenCalledWith(DISABLED_PLUGINS_SETTING_KEY);
    expect(settings.set).toHaveBeenCalledWith(DISABLED_PLUGINS_SETTING_KEY, ['dispatch-rules']);
    expect(settings.values[DISABLED_PLUGINS_SETTING_KEY]).toContain('dispatch-rules');
    expect(stateOf(runtime).pluginToggles['dispatch-rules']).toBe(false);
    expect(stateOf(runtime).pendingConfirmation).toBeNull();
    expect(stateOf(runtime).lastResult).toContain('立即生效');
    runtime.dispose();
  });

  it('取消时不改停用清单', async () => {
    const settings = settingsService();
    const runtime = runtimeWithToggle(settings);

    await runtime.handleCommand({ op: 'ask', question: '关闭派活规则插件' });
    await settle();
    await runtime.handleCommand({ op: 'cancel' });

    expect(settings.set).not.toHaveBeenCalled();
    expect(settings.values[DISABLED_PLUGINS_SETTING_KEY]).toEqual([]);
    expect(stateOf(runtime).pendingConfirmation).toBeNull();
    expect(stateOf(runtime).pluginToggles['dispatch-rules']).toBe(false);
    runtime.dispose();
  });
});
