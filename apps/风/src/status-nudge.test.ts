// 覆盖：命令行成员最后一条普通文字没写状态行时，先催两次再收尾，不直接记卡住。
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
} from '@earendil-works/pi-ai';
import { runCli, type Settings } from './cli.ts';
import { extractStatusLine, STATUS_LINE_NUDGE } from './repeat-guard.ts';
import type { StreamFn } from '@feng/agent-core';

function reply(text: string): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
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
  };
}

function streamOf(text: string): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: 'start', partial: reply('') });
    stream.push({ type: 'done', reason: 'stop', message: reply(text) });
  });
  return stream;
}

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

function fakeBridge() {
  const calls: { action: string }[] = [];
  return {
    calls,
    sendCommand(command: unknown): Promise<unknown> {
      const payload = (command as { payload: { action: string; requestId: string } }).payload;
      calls.push({ action: payload.action });
      return Promise.resolve({
        states: {
          'task-board/state': {
            state: {
              center: {
                lastResult: {
                  requestId: payload.requestId,
                  action: payload.action,
                  ok: true,
                  error: '',
                },
              },
            },
          },
        },
      });
    },
  };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

interface LogEvent {
  type: string;
  reason?: string;
  action?: string;
}

async function run(texts: string[]) {
  const lines: string[] = [];
  const sessionsDir = mkdtempSync(join(tmpdir(), 'status-nudge-'));
  cleanups.push(() => rmSync(sessionsDir, { recursive: true, force: true }));
  const bridge = fakeBridge();
  let call = 0;
  const streamFn: StreamFn = () => {
    const text = texts[Math.min(call, texts.length - 1)] ?? '';
    call += 1;
    return streamOf(text);
  };
  await runCli(
    { task: '改文件', taskId: 't99', who: '小风' },
    {
      settings,
      streamFn,
      sessionsDir,
      log: (line) => lines.push(line),
      taskBridge: bridge,
      gitRun: () => Promise.resolve(undefined),
    },
  );
  const events = lines.map((line) => JSON.parse(line) as LogEvent);
  return { events, bridge, sessionsDir, calls: call };
}

describe('状态行抽取', () => {
  it('认得常见状态行写法，没有状态行返回空串', () => {
    expect(extractStatusLine('状态：做完')).toBe('状态：做完');
    expect(extractStatusLine('改好了\n**状态：做完**\n提交号：abc')).toBe('状态：做完');
    expect(extractStatusLine('Status: 没做完：缺权限\n详情见会话')).toBe('状态: 没做完：缺权限');
    expect(extractStatusLine('状态：没做完：还差验证')).toBe('状态：没做完：还差验证');
    expect(extractStatusLine('接下来改测试再跑一遍')).toBe('');
  });

  it('首行状态行优先，正文引用的「状态：没做完」不把它盖掉', () => {
    expect(
      extractStatusLine(
        '**状态：做完**\nMarvis 回的一段：「状态：没做完：原因 —— 卡住，等本人处理」\n提交号：abc1234',
      ),
    ).toBe('状态：做完');
  });

  it('首行是状态行时，正文重写的状态行不改首行', () => {
    expect(extractStatusLine('状态：做完\n改好了，测试过了。\n状态：没做完：还差验证')).toBe(
      '状态：做完',
    );
  });

  it('首行没有状态行时，末尾重写的状态行照样按它算', () => {
    expect(extractStatusLine('改好了，测试过了。\n提交号：abc1234\n**状态：做完**')).toBe(
      '状态：做完',
    );
  });

  it('代码块里的状态行不算重写', () => {
    const fence = '```';
    expect(extractStatusLine(`说明写在前面\n${fence}\n状态：没做完\n${fence}`)).toBe('');
    expect(extractStatusLine(`说明写在前面\n${fence}\n状态：没做完\n${fence}\n状态：做完`)).toBe(
      '状态：做完',
    );
  });

  it('> 引用块和「」引文里的状态行不算重写', () => {
    expect(extractStatusLine('说明写在前面\n> 状态：没做完：等本人')).toBe('');
    expect(extractStatusLine('正文引用了「状态：没做完：等本人」这一句')).toBe('');
    expect(extractStatusLine('他写道：「状态：没做完\n原因在这」\n状态：做完')).toBe('状态：做完');
  });
});

describe('没写状态行先催两次', () => {
  it('最后一条没状态行先催一次，补交状态行后按做完收尾', async () => {
    const { events, bridge, sessionsDir, calls } = await run([
      '接下来改测试再跑一遍',
      '状态：做完\n报告：改好了，测试过了。',
    ]);
    const nudges = events.filter((e) => e.type === 'nudge' && e.reason === '没写状态行');
    expect(nudges).toHaveLength(1);
    expect(calls).toBe(2);
    expect(bridge.calls.filter((c) => c.action === 'submit')).toHaveLength(1);
    const session = readdirSync(sessionsDir)
      .map((name) => readFileSync(join(sessionsDir, name), 'utf8'))
      .join('\n');
    expect(session).toContain(STATUS_LINE_NUDGE);
  });

  it('连着三条没状态行，催两次后记卡住', async () => {
    const { events, bridge, calls } = await run([
      '改完了第一版，测试过了。',
      '改完了第二版，测试过了。',
      '改完了第三版，测试过了。',
    ]);
    const nudges = events.filter((e) => e.type === 'nudge' && e.reason === '没写状态行');
    expect(nudges).toHaveLength(2);
    expect(calls).toBe(3);
    expect(bridge.calls.filter((c) => c.action === 'stuck')).toHaveLength(1);
  });

  it('第一条就带状态行，不催直接收尾', async () => {
    const { events, bridge, calls } = await run(['状态：做完\n改好了，测试过了。']);
    expect(events.filter((e) => e.type === 'nudge' && e.reason === '没写状态行')).toHaveLength(0);
    expect(calls).toBe(1);
    expect(bridge.calls.filter((c) => c.action === 'submit')).toHaveLength(1);
  });
});
