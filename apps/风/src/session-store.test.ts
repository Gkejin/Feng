// 会话存取单测：边跑边写、进程中断后续接、残缺结尾修复。
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
} from '@earendil-works/pi-ai';
import { runCli, type Settings } from './cli.ts';
import { createSessionWriter, readSession, sessionFile } from './session-store.ts';
import type { AgentEvent, AgentMessage, StreamFn } from '@feng/agent-core';

type LogEvent = { type: 'session'; id: string; cwd: string; tools: string[] } | AgentEvent;

const settings: Settings = {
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
};

function assistant(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: '列目录完成，报告如下。' }],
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

function gatedStream(gate: Promise<void>, final: AssistantMessage): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  void gate.then(() => {
    stream.push({ type: 'start', partial: assistant({ content: [], stopReason: 'stop' }) });
    stream.push({ type: 'done', reason: 'stop', message: final });
  });
  return stream;
}

function userMessage(text: string, timestamp = Date.now()): AgentMessage {
  return { role: 'user', content: [{ type: 'text', text }], timestamp };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  vi.useRealTimers();
});

function tempSessionsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-session-test-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 等到条件成立；用于确认消息已经落盘，而不是靠固定睡眠猜时序。 */
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('等待条件超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function sessionIdFrom(lines: string[]): string {
  const line = lines.find((item) => item.includes('"type":"session"'));
  if (!line) throw new Error('没有找到 session 事件');
  return (JSON.parse(line) as Extract<LogEvent, { type: 'session' }>).id;
}

describe('会话边跑边写', () => {
  it('整次运行没结束前，用户消息、助手消息和工具结果已经落盘', async () => {
    const sessionsDir = tempSessionsDir();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      if (calls === 1) {
        return streamOf(
          assistant({
            stopReason: 'toolUse',
            content: [{ type: 'toolCall', id: 'tc-ls', name: 'ls', arguments: {} }],
          }),
        );
      }
      return gatedStream(gate, assistant());
    };
    const lines: string[] = [];
    let running: Promise<number> | undefined;
    try {
      running = runCli(
        { task: '列目录', cwd: sessionsDir },
        {
          settings: { ...settings, 工具: { ls: true } },
          streamFn,
          sessionsDir,
          log: (line) => lines.push(line),
        },
      );

      await waitFor(() => lines.some((line) => line.includes('"type":"session"')));
      const file = sessionFile(sessionsDir, sessionIdFrom(lines));
      await waitFor(() => readSession(file).some((message) => message.role === 'toolResult'));

      // 第二次模型请求还没返回（gate 没放），但前面的消息已经在盘上了（带工具的会话会先写一条 system）。
      const persisted = readSession(file);
      expect(persisted.map((message) => message.role)).toEqual([
        'system',
        'user',
        'assistant',
        'toolResult',
      ]);
    } finally {
      release();
      if (running) await running;
    }
    if (running === undefined) throw new Error('runCli 没有启动');
    const code = await running;
    expect(code).toBe(0);
    const file = sessionFile(sessionsDir, sessionIdFrom(lines));
    expect(readSession(file)).toHaveLength(5);
  });

  it('进程没走 finally 也能凭已写的消息接手续写', () => {
    const file = sessionFile(tempSessionsDir(), 'killed');
    const first = userMessage('原始任务', 1);
    const second = assistant({ timestamp: 2 });
    const writer = createSessionWriter(file, []);
    writer.sync([first]);
    writer.sync([first, second]);
    // 这里不调用 finally：模拟进程被强行结束。

    const reloaded = readSession(file);
    expect(reloaded).toEqual([first, second]);

    const nextWriter = createSessionWriter(file, reloaded);
    const third = userMessage('续接任务', 3);
    nextWriter.sync([...reloaded, third]);
    expect(readSession(file)).toEqual([first, second, third]);
  });

  it('半行结尾被丢弃，前面的消息保留', () => {
    const file = sessionFile(tempSessionsDir(), 'truncated');
    const message = userMessage('完整消息', 1);
    writeFileSync(file, `${JSON.stringify(message)}\n{"role":"user","content":`);
    expect(readSession(file)).toEqual([message]);
  });
});

describe('残缺结尾续接', () => {
  it('缺工具结果时补齐错误结果再续跑，不重复已有消息', async () => {
    const sessionsDir = tempSessionsDir();
    const sessionId = 'missing-tool-result';
    const file = sessionFile(sessionsDir, sessionId);
    const originalTask = userMessage('原始任务', 1);
    const pendingTool = assistant({
      stopReason: 'toolUse',
      content: [{ type: 'toolCall', id: 'tc-1', name: 'ls', arguments: {} }],
      timestamp: 2,
    });
    writeFileSync(file, `${JSON.stringify(originalTask)}\n${JSON.stringify(pendingTool)}\n`);

    const lines: string[] = [];
    const code = await runCli(
      { session: sessionId, task: '续接：完成剩余工作', mode: 'classic' },
      {
        settings,
        streamFn: () =>
          streamOf(assistant({ content: [{ type: 'text', text: '续接完成，报告如下。' }] })),
        sessionsDir,
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    const saved = readSession(file);
    expect(saved.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'toolResult',
      'user',
      'assistant',
    ]);
    expect(saved[2]).toMatchObject({
      role: 'toolResult',
      toolCallId: 'tc-1',
      isError: true,
    });
    expect(
      saved.filter((message) => JSON.stringify(message) === JSON.stringify(originalTask)),
    ).toHaveLength(1);
    expect(
      saved.filter((message) => JSON.stringify(message) === JSON.stringify(pendingTool)),
    ).toHaveLength(1);
  });

  it('末尾是没收尾的助手消息时丢掉半截再续跑', async () => {
    const sessionsDir = tempSessionsDir();
    const sessionId = 'unfinished-assistant';
    const file = sessionFile(sessionsDir, sessionId);
    const originalTask = userMessage('原始任务', 1);
    const half = assistant({
      stopReason: 'aborted',
      content: [{ type: 'text', text: '半截输出' }],
      timestamp: 2,
    });
    writeFileSync(file, `${JSON.stringify(originalTask)}\n${JSON.stringify(half)}\n`);

    const lines: string[] = [];
    const code = await runCli(
      { session: sessionId, task: '继续做完', mode: 'classic' },
      {
        settings,
        streamFn: () =>
          streamOf(assistant({ content: [{ type: 'text', text: '续接完成，报告如下。' }] })),
        sessionsDir,
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    const saved = readSession(file);
    expect(saved.map((message) => message.role)).toEqual(['user', 'user', 'assistant']);
    expect(readFileSync(file, 'utf8')).not.toContain('半截输出');
    expect(
      saved.filter((message) => JSON.stringify(message) === JSON.stringify(originalTask)),
    ).toHaveLength(1);
  });
});
