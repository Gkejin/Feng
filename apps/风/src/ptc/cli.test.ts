// 模式切换、执行边界拦直呼、假模型端到端：一次 run_code 调多个工具，并留下子调用事件。
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
} from '@earendil-works/pi-ai';
import type { AgentMessage, StreamFn } from '@feng/agent-core';
import { runCli, type Settings } from '../cli.ts';
import { collectFileOps, serializeConversation } from '../compaction.ts';
import { createFakeRuntime } from './fake-runtime.ts';
import { DIRECT_NATIVE_CALL_MESSAGE, RUN_CODE_TOOL_NAME } from './types.ts';

function settings(overrides: Partial<Settings> = {}): Settings {
  return {
    模型: {
      服务: 'magpie',
      接口: 'anthropic-messages',
      地址: 'http://127.0.0.1:3425',
      模型名: 'group/group',
      密钥: 'test-key-not-real',
      上下文窗口: 200000,
      单次最多输出: 32000,
    },
    工具: {},
    ...overrides,
  };
}

function assistant(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: '完成。' }],
    api: 'anthropic-messages',
    provider: 'magpie',
    model: 'group/group',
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

function streamOf(final: AssistantMessage): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: 'start', partial: assistant({ content: [], stopReason: 'stop' }) });
    stream.push({ type: 'done', reason: 'stop', message: final });
  });
  return stream;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  vi.useRealTimers();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-ptc-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sessionLines(dir: string): Record<string, unknown>[] {
  const files = readdirSync(dir);
  expect(files).toHaveLength(1);
  return readFileSync(join(dir, files[0]), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('工作模式切换', () => {
  it('没配设置项时默认 ptc，classic 可切回', async () => {
    const lines: string[] = [];
    const code = await runCli(
      { task: '检查默认模式' },
      {
        settings: settings(),
        sessionsDir: tempDir(),
        streamFn: () => streamOf(assistant()),
        log: (line) => lines.push(line),
      },
    );
    expect(code).toBe(0);
    expect(
      lines
        .map((line) => JSON.parse(line) as { type?: string; mode?: string })
        .find((event) => event.type === 'session')?.mode,
    ).toBe('ptc');
  });

  it('设置项「模式」可切到 ptc，命令行 --mode 优先', async () => {
    async function modeOf(
      config: Parameters<typeof runCli>[0],
      configSettings: Settings,
    ): Promise<string | undefined> {
      const lines: string[] = [];
      const code = await runCli(config, {
        settings: configSettings,
        streamFn: () => streamOf(assistant()),
        ptcRuntime: createFakeRuntime(),
        sessionsDir: tempDir(),
        log: (line) => lines.push(line),
      });
      expect(code).toBe(0);
      return lines
        .map((line) => JSON.parse(line) as { type?: string; mode?: string })
        .find((event) => event.type === 'session')?.mode;
    }

    expect(await modeOf({ task: '检查模式' }, settings({ 模式: 'ptc' }))).toBe('ptc');
    expect(await modeOf({ task: '检查模式', mode: 'ptc' }, settings({ 模式: 'classic' }))).toBe(
      'ptc',
    );
    expect(await modeOf({ task: '检查模式', mode: 'classic' }, settings({ 模式: 'ptc' }))).toBe(
      'classic',
    );
  });

  it('无效模式明确报错；不注入运行时时用真运行时', async () => {
    await expect(
      runCli({ task: '检查模式', mode: 'bad' }, { settings: settings(), sessionsDir: tempDir() }),
    ).rejects.toThrow('工作模式无效');

    const lines: string[] = [];
    const code = await runCli(
      { task: '检查模式', mode: 'ptc' },
      {
        settings: settings(),
        streamFn: () => streamOf(assistant()),
        sessionsDir: tempDir(),
        log: (line) => lines.push(line),
      },
    );
    expect(code).toBe(0);
    expect(
      lines
        .map((line) => JSON.parse(line) as { type?: string; mode?: string })
        .find((event) => event.type === 'session')?.mode,
    ).toBe('ptc');
  });
});

describe('ptc 执行边界', () => {
  it('模型只看到 run_code；直呼原生工具被拒并回一句改用 run_code', async () => {
    const contexts: Record<string, unknown>[][] = [];
    const streamFn: StreamFn = (_model, context) => {
      contexts.push(context.messages as Record<string, unknown>[]);
      return streamOf(
        contexts.length === 1
          ? assistant({
              stopReason: 'toolUse',
              content: [
                {
                  type: 'toolCall',
                  id: 'tc-native',
                  name: 'ls',
                  arguments: { path: '.' },
                },
              ] as AssistantMessage['content'],
            })
          : assistant({ content: [{ type: 'text', text: '已经改用 run_code 完成。' }] }),
      );
    };
    const dir = tempDir();
    const lines: string[] = [];
    const code = await runCli(
      { task: '直呼原生工具', mode: 'ptc', tools: 'ls' },
      {
        settings: settings(),
        streamFn,
        ptcRuntime: createFakeRuntime(),
        sessionsDir: dir,
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    const firstSystem = contexts[0].find((message) => message.role === 'system') as {
      toolsAdded?: { name: string }[];
    };
    expect(firstSystem.toolsAdded?.map((tool) => tool.name)).toEqual([RUN_CODE_TOOL_NAME]);
    const results = sessionLines(dir).filter((message) => message.role === 'toolResult');
    expect(results).toHaveLength(1);
    expect(JSON.stringify(results[0].content)).toContain(DIRECT_NATIVE_CALL_MESSAGE);
  });
});

describe('假模型端到端', () => {
  it('一次 run_code 调多个工具，统计靠子调用事件', async () => {
    const cwd = tempDir();
    writeFileSync(join(cwd, 'a.txt'), '甲文件内容');
    writeFileSync(join(cwd, 'b.txt'), '乙文件内容');
    const sessionsDir = tempDir();
    const lines: string[] = [];
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(
        calls === 1
          ? assistant({
              stopReason: 'toolUse',
              content: [
                {
                  type: 'toolCall',
                  id: 'tc-run-code',
                  name: RUN_CODE_TOOL_NAME,
                  arguments: {
                    code: [
                      'const files = await ls({ path: "." });',
                      'const body = await read({ path: "a.txt" });',
                      'inspect(body.text, files.text.length > 0);',
                    ].join('\n'),
                    description: '列目录并读一个文件',
                  },
                },
              ] as AssistantMessage['content'],
            })
          : assistant({ content: [{ type: 'text', text: '已完成：列目录并读了 a.txt。' }] }),
      );
    };

    const code = await runCli(
      { task: '一次调多个工具', mode: 'ptc', tools: 'ls,read', cwd },
      {
        settings: settings(),
        streamFn,
        ptcRuntime: createFakeRuntime(),
        sessionsDir,
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    expect(calls).toBe(2); // 一次 run_code 工具调用 + 最后一次收尾回复
    const messages = sessionLines(sessionsDir);
    const assistants = messages.filter((message) => message.role === 'assistant');
    expect(assistants).toHaveLength(2);
    const toolCalls = assistants.flatMap((message) =>
      ((message.content as { type?: string }[]) ?? []).filter((part) => part.type === 'toolCall'),
    );
    expect(toolCalls).toHaveLength(1);

    const events = lines
      .map((line) => JSON.parse(line) as { type?: string })
      .filter((event) => event.type === 'ptc_subcall') as {
      tool: string;
      durationMs: number;
      resultBytes: number;
    }[];
    expect(events.map((event) => event.tool)).toEqual(['ls', 'read']);
    expect(
      events.every((event) => Number.isFinite(event.durationMs) && event.resultBytes > 0),
    ).toBe(true);

    const runResult = messages.find((message) => message.toolName === RUN_CODE_TOOL_NAME) as {
      details?: { subcallEvents?: unknown[]; truncated?: boolean };
      content?: { type: string; text?: string }[];
    };
    expect(runResult.details?.subcallEvents).toHaveLength(2);
    expect(JSON.stringify(runResult.content)).toContain('甲文件内容');
  });
});

describe('压缩器认得 run_code 结果', () => {
  it('从 run_code 结果 details 里续接文件清单，并在摘要文本里列出子调用', () => {
    const messages = [
      {
        role: 'toolResult',
        toolName: RUN_CODE_TOOL_NAME,
        content: [{ type: 'text', text: '交回结果：ok' }],
        details: {
          subcallEvents: [
            { tool: 'write', paths: ['src/新建.ts'] },
            { tool: 'read', paths: ['src/旧.ts'] },
          ],
        },
      },
    ] as unknown as AgentMessage[];

    const files = collectFileOps(messages);
    expect(files.changed).toEqual(['src/新建.ts']);
    expect(files.read).toEqual(['src/旧.ts']);
    expect(serializeConversation(messages)).toContain('子调用：write, read');
  });
});
