// 用假流函数验证催促重试与看门狗，不真的调接口。
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createAssistantMessageEventStream,
  formatUserAgent,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Message as MessageParam,
} from '@earendil-works/pi-ai';
import { streamSimple, type Model } from '@earendil-works/pi-ai/compat';
import {
  FENG_MODEL_ENV,
  FENG_THINKING_LEVEL_ENV,
  TASK_MCP_PROTOCOL,
  taskMcpPipeName,
} from '@feng/contracts';
import {
  KEYLESS_API_KEY,
  runCli,
  type Settings,
  type SignalSource,
  type TaskPipeLink,
} from './cli.ts';
import { EMPTY_FINAL_NUDGE } from './repeat-guard.ts';
import {
  DEFAULT_TOTAL_TIMEOUT_MS,
  RUN_CODE_TOOL_NAME,
  type PtcRuntime,
  type PtcRunResult,
} from './ptc/index.ts';
import { EMPTY_PROJECT_RULES } from '@feng/agent-core';
import type { AgentEvent, StreamFn } from '@feng/agent-core';

/** runCli 与智能体写回日志行里的事件，测试按 type 过滤、读 reason。 */
type LogEvent =
  | { type: 'session'; id: string; cwd: string; tools: string[] }
  | { type: 'timeout' }
  | { type: 'retry'; reason: string }
  | { type: 'nudge'; reason: string }
  | { type: 'report_nudge'; reason: string; 原回复: string }
  | {
      type: 'intent_only_nudge';
      reason: string;
      attempt: number;
      limit: number;
      原回复: string;
    }
  | { type: 'intent_only_stop'; reason: string; nudges: number; 原回复: string }
  | {
      type: 'text_tool_call_nudge';
      reason: string;
      attempt: number;
      limit: number;
      原回复: string;
    }
  | { type: 'text_tool_call_stop'; reason: string; nudges: number; 原回复: string }
  | { type: 'empty_reply_limit'; reason: string; consecutive: number; total: number }
  | {
      type: 'repeat_interrupt';
      reason: string;
      attempt: number;
      limit: number;
      kind?: string;
      samples?: string[];
      repeats?: number;
    }
  | { type: 'error'; message: string; reason?: string }
  | { type: 'task_board'; action: string; ok: boolean; error: string }
  | { type: 'request_budget'; level: string; 请求次数: number }
  | { type: 'first_event'; ms: number }
  | AgentEvent;

function parseLog(line: string): LogEvent {
  return JSON.parse(line) as LogEvent;
}

const isNudgeEvent = (event: LogEvent): event is Extract<LogEvent, { type: 'nudge' }> =>
  event.type === 'nudge';

const isReportNudgeEvent = (
  event: LogEvent,
): event is Extract<LogEvent, { type: 'report_nudge' }> => event.type === 'report_nudge';

const isIntentOnlyNudgeEvent = (
  event: LogEvent,
): event is Extract<LogEvent, { type: 'intent_only_nudge' }> => event.type === 'intent_only_nudge';

const isIntentOnlyStopEvent = (
  event: LogEvent,
): event is Extract<LogEvent, { type: 'intent_only_stop' }> => event.type === 'intent_only_stop';

const isTextToolCallNudgeEvent = (
  event: LogEvent,
): event is Extract<LogEvent, { type: 'text_tool_call_nudge' }> =>
  event.type === 'text_tool_call_nudge';

const isTextToolCallStopEvent = (
  event: LogEvent,
): event is Extract<LogEvent, { type: 'text_tool_call_stop' }> =>
  event.type === 'text_tool_call_stop';

const isEmptyReplyLimitEvent = (
  event: LogEvent,
): event is Extract<LogEvent, { type: 'empty_reply_limit' }> => event.type === 'empty_reply_limit';

const isRepeatInterruptEvent = (
  event: LogEvent,
): event is Extract<LogEvent, { type: 'repeat_interrupt' }> => event.type === 'repeat_interrupt';

const isErrorEvent = (event: LogEvent): event is Extract<LogEvent, { type: 'error' }> =>
  event.type === 'error';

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

function message(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: 'done' }],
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

function streamOf(
  final: AssistantMessage,
  kind: 'done' | 'error' = 'done',
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: 'start', partial: message({ content: [], stopReason: 'stop' }) });
    if (kind === 'done') {
      stream.push({ type: 'done', reason: 'stop', message: final });
    } else {
      stream.push({
        type: 'error',
        reason: final.stopReason === 'aborted' ? 'aborted' : 'error',
        error: final,
      });
    }
  });
  return stream;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  vi.useRealTimers();
});

function tempSessionsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-test-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe('对外身份与版本', () => {
  it('请求头 User-Agent 以 feng 开头，不含 pi', async () => {
    let userAgent = '';
    const streamFn: StreamFn = (_model, _context, options) => {
      userAgent = formatUserAgent(options?.identity);
      return streamOf(message());
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '检查请求头' },
      { settings, streamFn, sessionsDir: tempSessionsDir(), log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(userAgent.startsWith('feng/')).toBe(true);
    expect(userAgent.includes('pi/')).toBe(false);
  });

  it('--version 输出含 feng 的文字标志', async () => {
    const lines: string[] = [];
    const code = await runCli({ version: true }, { log: (line) => lines.push(line) });

    expect(code).toBe(0);
    expect(lines.join('\n')).toContain('feng');
  });

  it('任务原文只有空白时直接报错，不白起一轮模型', async () => {
    const streamFn = vi.fn<StreamFn>(() => streamOf(message()));
    await expect(
      runCli(
        { task: ' \n ' },
        { settings, streamFn, sessionsDir: tempSessionsDir(), log: () => undefined },
      ),
    ).rejects.toThrow('缺少任务文字');
    expect(streamFn).not.toHaveBeenCalled();
  });
});

describe('会话标识与缓存键', () => {
  const sessionIdFrom = (lines: string[]): string => {
    const event = lines.map(parseLog).find((item) => item.type === 'session');
    if (event?.type !== 'session') throw new Error('没有 session 事件');
    return event.id;
  };

  it('每个请求都带两个会话头；OpenAI 兼容接口再带 prompt_cache_key', async () => {
    const headers: Record<string, unknown>[] = [];
    const keys: unknown[] = [];
    const sessionIds: unknown[] = [];
    const openAISettings: Settings = {
      ...settings,
      模型: { ...settings.模型, 接口: 'openai-completions' },
    };
    const streamFn: StreamFn = (model, _context, options) => {
      headers.push({ ...(options?.headers as Record<string, unknown> | undefined) });
      keys.push(options?.samplingParams?.prompt_cache_key);
      sessionIds.push(options?.sessionId);
      return streamOf(message({ api: model.api }));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '检查会话头' },
      {
        settings: openAISettings,
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    const id = sessionIdFrom(lines);
    expect(headers.length).toBeGreaterThan(0);
    for (const h of headers) {
      expect(h['x-session-affinity']).toBe(id);
      expect(h['X-Magpie-Session']).toBe(id);
    }
    for (const key of keys) expect(key).toBe(id);
    for (const sid of sessionIds) expect(sid).toBe(id);
  });

  it('Anthropic 接口不带 prompt_cache_key，续会话时两个头的值不变', async () => {
    const sessionsDir = tempSessionsDir();
    const firstHeaders: Record<string, unknown>[] = [];
    const firstStream: StreamFn = (_model, _context, options) => {
      firstHeaders.push({ ...(options?.headers as Record<string, unknown> | undefined) });
      expect(options?.samplingParams?.prompt_cache_key).toBeUndefined();
      return streamOf(message());
    };
    const firstLines: string[] = [];
    const firstCode = await runCli(
      { task: '第一轮' },
      { settings, streamFn: firstStream, sessionsDir, log: (line) => firstLines.push(line) },
    );
    expect(firstCode).toBe(0);
    const id = sessionIdFrom(firstLines);

    const resumedHeaders: Record<string, unknown>[] = [];
    const resumedStream: StreamFn = (_model, _context, options) => {
      resumedHeaders.push({ ...(options?.headers as Record<string, unknown> | undefined) });
      return streamOf(message());
    };
    const resumedCode = await runCli(
      { task: '第二轮', session: id },
      { settings, streamFn: resumedStream, sessionsDir, log: () => undefined },
    );
    expect(resumedCode).toBe(0);
    expect(resumedHeaders.length).toBeGreaterThan(0);
    for (const h of resumedHeaders) {
      expect(h['x-session-affinity']).toBe(id);
      expect(h['X-Magpie-Session']).toBe(id);
    }
    expect(firstHeaders.length).toBeGreaterThan(0);
  });
});

describe('--session-id：有这段会话就接着做，没有就用这个编号新开', () => {
  const sessionLine = (lines: string[]) => {
    const event = lines.map(parseLog).find((item) => item.type === 'session');
    if (event?.type !== 'session') throw new Error('没有 session 事件');
    return event as { id: string; systemPrompt?: { resumed?: boolean } };
  };

  it('第一次新开、带上系统提示词；第二次接着同一段，不再拼提示词', async () => {
    const sessionsDir = tempSessionsDir();
    let loads = 0;
    const loadSystemPrompt = () => {
      loads += 1;
      return { text: '风的规矩', sections: [], digest: 'abc' };
    };
    const streamFn: StreamFn = () => streamOf(message());
    const first: string[] = [];
    const firstCode = await runCli(
      { task: '第一轮', sessionId: 'gs-1' },
      { settings, streamFn, sessionsDir, loadSystemPrompt, log: (line) => first.push(line) },
    );
    expect(firstCode).toBe(0);
    expect(sessionLine(first).id).toBe('gs-1');
    expect(readdirSync(sessionsDir)).toEqual(['gs-1.jsonl']);

    const second: string[] = [];
    const secondCode = await runCli(
      { task: '第二轮', sessionId: 'gs-1' },
      { settings, streamFn, sessionsDir, loadSystemPrompt, log: (line) => second.push(line) },
    );
    expect(secondCode).toBe(0);
    expect(loads).toBe(1);
    expect(sessionLine(second)).toMatchObject({ id: 'gs-1', systemPrompt: { resumed: true } });
    const saved = readFileSync(join(sessionsDir, 'gs-1.jsonl'), 'utf8');
    expect(saved).toContain('第一轮');
    expect(saved).toContain('第二轮');
  });

  it('编号里有路径符号就报错，不建会话文件', async () => {
    const sessionsDir = tempSessionsDir();
    await expect(
      runCli(
        { task: '做事', sessionId: '..\\别处' },
        { settings, streamFn: () => streamOf(message()), sessionsDir, log: () => undefined },
      ),
    ).rejects.toThrow('--session-id 只能用');
    expect(readdirSync(sessionsDir)).toEqual([]);
  });

  it('--session 和 --session-id 一起给就报错', async () => {
    await expect(
      runCli(
        { task: '做事', session: 'a', sessionId: 'b' },
        {
          settings,
          streamFn: () => streamOf(message()),
          sessionsDir: tempSessionsDir(),
          log: () => undefined,
        },
      ),
    ).rejects.toThrow('只能给一个');
  });
});

describe('调用方交来的 MCP 服务器', () => {
  it('总是接上；和配置文件里重名的用调用方那份；它的环境变量不进日志', async () => {
    const connected: string[] = [];
    const lines: string[] = [];
    const code = await runCli(
      { task: '用一下派活的工具' },
      {
        settings,
        streamFn: () => streamOf(message()),
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
        mcpConfig: {
          servers: [
            { name: 'tasks', url: 'http://127.0.0.1:1/mcp', enabled: true },
            { name: 'web', url: 'http://127.0.0.1:2/mcp', enabled: true },
            { name: 'off', url: 'http://127.0.0.1:3/mcp', enabled: false },
          ],
        },
        extraMcpServers: [
          {
            name: 'tasks',
            command: 'node',
            args: ['tasks.mjs'],
            env: { FENG_BASE_TOKEN: 'token-not-for-logs' },
            enabled: true,
          },
        ],
        connectMcp: (server) => {
          connected.push('command' in server ? `${server.name}:本机程序` : `${server.name}:网址`);
          return Promise.resolve({
            connected: true,
            listTools: () => Promise.resolve([]),
            callTool: () => Promise.resolve({ content: [] }),
            close: () => Promise.resolve(),
          });
        },
      },
    );
    expect(code).toBe(0);
    expect(connected).toEqual(['web:网址', 'tasks:本机程序']);
    expect(lines.join('\n')).not.toContain('token-not-for-logs');
  });
});

describe('空回复与思考超额重试', () => {
  it('思考吃光输出额度时换针对性催促重试', async () => {
    const emptyReasoning = message({
      content: [{ type: 'thinking', thinking: 'x' }] as AssistantMessage['content'],
      stopReason: 'error',
      errorMessage:
        "an empty reply (the model answered nothing; try again) — cut at its length, the whole output spent on reasoning (the request's limit was 32000 tokens: raise max_tokens in the agent, or ask for less reasoning)",
    });
    const calls: string[] = [];
    const streamFn: StreamFn = () => {
      calls.push('call');
      return streamOf(
        calls.length === 1
          ? emptyReasoning
          : message({ content: [{ type: 'text', text: '答案' }] }),
      );
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '读文件' },
      { settings, streamFn, sessionsDir: tempSessionsDir(), log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toHaveLength(2);
    const nudges = lines.map(parseLog).filter(isNudgeEvent);
    expect(nudges).toHaveLength(1);
    expect(nudges[0].reason).toContain('思考用光');
  });

  it('两次都失败时退出码非 0，且会话已写回', async () => {
    const emptyReasoning = message({
      content: [{ type: 'thinking', thinking: 'x' }] as AssistantMessage['content'],
      stopReason: 'error',
      errorMessage:
        'empty reply — cut at its length, the whole output spent on reasoning; raise max_tokens',
    });
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(emptyReasoning, 'error');
    };
    const sessionsDir = tempSessionsDir();
    const lines: string[] = [];
    const code = await runCli(
      { task: '读文件' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(1);
    expect(calls).toBe(3); // 首次 + 两次催促
    expect(lines.map(parseLog).filter((event) => event.type === 'nudge')).toHaveLength(2);
    expect(
      lines.map(parseLog).filter((event) => event.type === 'message_end').length,
    ).toBeGreaterThan(0);
  });
});

describe('连着空回的催促不连排', () => {
  it('两次空回催促后，会话历史里只有一条同文催促', async () => {
    const blank = () =>
      message({ content: [{ type: 'thinking', thinking: 'x' }] as AssistantMessage['content'] });
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(blank());
    };
    const sessionsDir = tempSessionsDir();
    const lines: string[] = [];
    const code = await runCli(
      { task: '读文件' },
      {
        settings,
        streamFn,
        sessionsDir,
        sleepFn: () => Promise.resolve(),
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(1);
    // 首轮 + 4 次原样重试 + 2 次催促；第二次催促不再追加用户消息，而是续跑同一句。
    expect(calls).toBe(7);
    const session = readdirSync(sessionsDir)
      .map((name) => readFileSync(join(sessionsDir, name), 'utf8'))
      .join('\n');
    const nudges = session
      .split('\n')
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line) as { role?: string; content?: { type?: string; text?: string }[] },
      )
      .filter(
        (item) =>
          item.role === 'user' &&
          item.content?.some((part) => part.type === 'text' && part.text === EMPTY_FINAL_NUDGE),
      );
    expect(nudges).toHaveLength(1);
    const nudgeEvents = lines.map(parseLog).filter(isNudgeEvent);
    expect(nudgeEvents.length).toBeGreaterThanOrEqual(2);
  });
});

describe('助手正文思考清洗', () => {
  it('stdout 和落盘会话剥掉 text 块里的思考，保留独立 thinking 与代码块示例', async () => {
    const thought = '这段内部思考不该出现在正文';
    const codeExample = '<think>代码块示例</think>';
    const dirtyText =
      '<think>' + thought + '</think>正式正文：已剥掉思考。\n\n```html\n' + codeExample + '\n```';
    const finalMessage = message({
      content: [
        { type: 'thinking', thinking: '独立思考块' },
        { type: 'text', text: dirtyText },
      ] as AssistantMessage['content'],
    });
    const sessionsDir = tempSessionsDir();
    const lines: string[] = [];
    const code = await runCli(
      { task: '检查输出' },
      {
        settings,
        streamFn: () => streamOf(finalMessage),
        sessionsDir,
        log: (line) => lines.push(line),
      },
    );

    const expectedContent = [
      { type: 'thinking', thinking: '独立思考块' },
      {
        type: 'text',
        text: '正式正文：已剥掉思考。\n\n```html\n<think>代码块示例</think>\n```',
      },
    ];
    expect(code).toBe(0);
    const outputEvent = lines
      .map(
        (line) =>
          JSON.parse(line) as {
            type?: string;
            message?: { role?: string; content?: unknown };
          },
      )
      .find((event) => event.type === 'message_end' && event.message?.role === 'assistant');
    expect(outputEvent?.message?.content).toEqual(expectedContent);

    const session = readdirSync(sessionsDir)
      .map((name) => readFileSync(join(sessionsDir, name), 'utf8'))
      .join('\n');
    const persisted = session
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { role?: string; content?: unknown });
    expect(persisted.find((item) => item.role === 'assistant')?.content).toEqual(expectedContent);
    expect(session).not.toContain(thought);
    expect(session).toContain(codeExample);
  });
});

describe('空回复处理', () => {
  /** 不真等：把每次退避的毫秒数记下来给断言看。 */
  function recordWait(waits: number[]) {
    return (ms: number) => {
      waits.push(ms);
      return Promise.resolve();
    };
  }

  function blank(stopReason: AssistantMessage['stopReason'] = 'stop'): AssistantMessage {
    return message({
      content: [{ type: 'thinking', thinking: 'x' }] as AssistantMessage['content'],
      stopReason,
    });
  }

  function toolProgress(): AssistantMessage {
    return message({
      stopReason: 'toolUse',
      content: [
        { type: 'toolCall', id: 'tc-progress', name: 'progress-tool', arguments: {} },
      ] as AssistantMessage['content'],
    });
  }

  it('空回复从会话去掉后原样重来，不追加催促话', async () => {
    const contexts: MessageParam[][] = [];
    const streamFn: StreamFn = (_model, context) => {
      contexts.push(context.messages ?? []);
      return streamOf(
        contexts.length === 1
          ? blank()
          : message({ content: [{ type: 'text', text: '接着做完' }] }),
      );
    };
    const lines: string[] = [];
    const waits: number[] = [];
    const sessionsDir = tempSessionsDir();
    const code = await runCli(
      { task: '读文件' },
      {
        settings,
        streamFn,
        sessionsDir,
        log: (line) => lines.push(line),
        sleepFn: recordWait(waits),
      },
    );

    const events = lines.map(parseLog);
    const saved = readFileSync(join(sessionsDir, readdirSync(sessionsDir)[0]), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as AssistantMessage);
    expect(code).toBe(0);
    expect(contexts).toHaveLength(2);
    expect(JSON.stringify(contexts[1])).not.toContain('活还没做完');
    expect(events.filter((event) => event.type === 'retry')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'nudge')).toHaveLength(0);
    // 原样重发前先退避一下，不立刻白烧一次请求。
    expect(waits).toEqual([2_000]);
    expect(
      saved.filter(
        (part) =>
          part.role === 'assistant' && JSON.stringify(part.content).includes('"thinking":"x"'),
      ),
    ).toHaveLength(0);
  });

  it('连续四次空回复才催，error 空回复也照此处理', async () => {
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      const empty = calls <= 5;
      const final = empty
        ? blank('error')
        : message({ content: [{ type: 'text', text: '真正结果' }] });
      return streamOf(final, empty ? 'error' : 'done');
    };
    const lines: string[] = [];
    const waits: number[] = [];
    const code = await runCli(
      { task: '读文件' },
      {
        settings,
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
        sleepFn: recordWait(waits),
      },
    );

    expect(code).toBe(0);
    expect(calls).toBe(6);
    // 连着第几次空回复就等多久：重发四次、催一次，等待一次比一次长，最长 20 秒。
    expect(waits).toEqual([2_000, 4_000, 8_000, 16_000, 20_000]);
    const events = lines.map(parseLog);
    expect(events.filter((event) => event.type === 'retry')).toHaveLength(4);
    expect(events.filter((event) => event.type === 'nudge')).toHaveLength(1);
    expect(events.find(isNudgeEvent)?.reason).toContain('空回复');
  });

  it('中间有工具调用后连续计数清零', async () => {
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      const final =
        calls === 3
          ? toolProgress()
          : calls === 5
            ? message({ content: [{ type: 'text', text: '完成' }] })
            : blank();
      return streamOf(final);
    };
    const lines: string[] = [];
    const waits: number[] = [];
    const code = await runCli(
      { task: '读文件' },
      {
        settings,
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
        sleepFn: recordWait(waits),
      },
    );

    expect(code).toBe(0);
    expect(calls).toBe(5);
    // 有了进展，退避也从头算。
    expect(waits).toEqual([2_000, 4_000, 2_000]);
    const events = lines.map(parseLog);
    expect(events.filter((event) => event.type === 'retry')).toHaveLength(3);
    expect(events.filter((event) => event.type === 'nudge')).toHaveLength(0);
  });

  it('空回复达到整次运行总上限时退出码非 0，会话仍写回', async () => {
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(calls % 6 === 0 ? toolProgress() : blank());
    };
    const lines: string[] = [];
    const waits: number[] = [];
    const sessionsDir = tempSessionsDir();
    const code = await runCli(
      { task: '读文件' },
      {
        settings,
        streamFn,
        sessionsDir,
        log: (line) => lines.push(line),
        sleepFn: recordWait(waits),
      },
    );

    expect(code).toBe(1);
    // 每段连着 5 次失败（原样重发 4 次、催 1 次）、有了进展退一格：净涨 4，攒满 12 次要到第 3 段，第 17 次回复触发上限。
    expect(calls).toBe(17);
    const events = lines.map(parseLog);
    expect(events.filter((event) => event.type === 'retry')).toHaveLength(12);
    expect(events.filter((event) => event.type === 'nudge')).toHaveLength(2);
    expect(waits).toHaveLength(14);
    expect(Math.max(...waits)).toBeLessThanOrEqual(20_000);
    expect(events.find(isEmptyReplyLimitEvent)?.reason).toContain('空回复太多');
    expect(readdirSync(sessionsDir)).toHaveLength(1);
  });
});

describe('限流与服务端出错', () => {
  it('429 空错误不当空回复：按 retry-after 等过再发，流函数收到 pi 的重试次数', async () => {
    const order: string[] = [];
    const optionsSeen: { maxRetries?: number; maxRetryDelayMs?: number }[] = [];
    let calls = 0;
    const streamFn: StreamFn = (_model, _context, options) => {
      calls += 1;
      order.push(`请求${calls}`);
      optionsSeen.push({
        maxRetries: options?.maxRetries,
        maxRetryDelayMs: options?.maxRetryDelayMs,
      });
      return calls === 1
        ? streamOf(
            message({
              stopReason: 'error',
              errorMessage: '429 Too Many Requests; retry-after: 3',
              content: [{ type: 'thinking', thinking: 'x' }],
            }),
            'error',
          )
        : streamOf(
            message({ content: [{ type: 'text', text: '状态：做完\n改好了，测试通过。' }] }),
          );
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '读文件' },
      {
        settings,
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
        sleepFn: (ms) => {
          order.push(`等${ms}`);
          return Promise.resolve();
        },
      },
    );

    expect(code).toBe(0);
    expect(calls).toBe(2);
    expect(order).toEqual(['请求1', '等3000', '请求2']);
    expect(optionsSeen[0]).toEqual({ maxRetries: 2, maxRetryDelayMs: 60_000 });
    const events = lines.map(parseLog);
    expect(events.filter((event) => event.type === 'retry').map((event) => event.reason)).toEqual([
      '限流或服务端出错，按 retry-after 等一等再重试',
    ]);
    expect(events.filter((event) => event.type === 'nudge')).toHaveLength(0);
  });

  it('上游回 error 但已吐出半截正文：催一句接着说完，不把半截当收工', async () => {
    const contexts: MessageParam[][] = [];
    let calls = 0;
    const streamFn: StreamFn = (_model, context) => {
      calls += 1;
      contexts.push(context.messages ?? []);
      return calls === 1
        ? streamOf(
            message({
              stopReason: 'error',
              errorMessage: 'upstream closed the stream',
              content: [{ type: 'text', text: '前半截正文' }],
            }),
            'error',
          )
        : streamOf(
            message({ content: [{ type: 'text', text: '状态：做完\n后半截写完，已提交。' }] }),
          );
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '读文件' },
      { settings, streamFn, sessionsDir: tempSessionsDir(), log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(2);
    const nudges = lines.map(parseLog).filter(isNudgeEvent);
    expect(nudges.map((event) => event.reason)).toEqual(['回复中途断了，已吐出半截正文']);
    expect(JSON.stringify(contexts[1])).toContain('接着说完');
  });
});

describe('看门狗', () => {
  it('首个事件超时就中止当前请求并重发，重发成功就收工', async () => {
    let calls = 0;
    let aborted = false;
    const streamFn: StreamFn = (_model, _context, options) => {
      calls += 1;
      if (calls === 1) {
        options?.signal?.addEventListener('abort', () => {
          aborted = true;
        });
        // 永远不发事件，等看门狗掐断。
        return createAssistantMessageEventStream();
      }
      return streamOf(message({ content: [{ type: 'text', text: '重试成功' }] }));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '读文件' },
      {
        settings,
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
        timeoutMs: 10,
      },
    );

    expect(code).toBe(0);
    expect(calls).toBe(2);
    const events = lines.map(parseLog);
    // 首个事件超时走看门狗内部重发：第一炮被掐断即重发，不报 timeout、不催模型，
    // 重发那条回复的 message_end 才记 first_event（首个内容事件）。
    expect(events.filter((event) => event.type === 'timeout')).toHaveLength(0);
    expect(events.filter((event) => event.type === 'nudge')).toHaveLength(0);
    expect(events.filter((event) => event.type === 'first_event')).toHaveLength(1);
    expect(aborted).toBe(true);
  });

  it('看门狗首包重问一次还超时时退出码非 0', async () => {
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return createAssistantMessageEventStream();
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '读文件' },
      {
        settings,
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
        timeoutMs: 10,
      },
    );

    // 一轮 = 原请求 + 最多一次重问 = 2 次请求；超时催一轮后又是 2 次，共 4 次。
    expect(code).toBe(1);
    expect(calls).toBe(4);
    const events = lines.map(parseLog);
    expect(events.filter((event) => event.type === 'timeout')).toHaveLength(2);
    expect(events.filter((event) => event.type === 'nudge')).toHaveLength(1);
  });
});

describe('复读死循环', () => {
  /** 现场那种复读流：思考里一行几个词来回念，一直不发工具调用。 */
  function streamOfRepeatLoop(): AssistantMessageEventStream {
    const stream = createAssistantMessageEventStream();
    const partial = message({ content: [], stopReason: 'stop' });
    queueMicrotask(() => {
      stream.push({ type: 'start', partial });
      for (let i = 0; i < 40; i++) {
        stream.push({
          type: 'thinking_delta',
          contentIndex: 0,
          delta: 'Call.\nNow.\nOutput.\n(End analysis.)\n',
          partial,
        });
      }
      stream.push({ type: 'done', reason: 'stop', message: message() });
    });
    return stream;
  }

  const sessionText = (dir: string): string =>
    readdirSync(dir)
      .map((name) => readFileSync(join(dir, name), 'utf8'))
      .join('\n');

  it('复读流被中断后重发，第二次正常就收工', async () => {
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return calls === 1
        ? streamOfRepeatLoop()
        : streamOf(message({ content: [{ type: 'text', text: '改完了' }] }));
    };
    const sessionsDir = tempSessionsDir();
    const lines: string[] = [];
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(2);
    const repeats = lines.map(parseLog).filter(isRepeatInterruptEvent);
    expect(repeats).toHaveLength(1);
    expect(repeats[0].reason).toBe('复读中断');
    expect(repeats[0].attempt).toBe(1);
    expect(repeats[0].limit).toBe(2);
    // 被打断的那条回复已从会话删掉，写回的文件里没有它；成功那轮照常留下。
    expect(sessionText(sessionsDir)).not.toContain('repeat-loop');
    expect(sessionText(sessionsDir)).toContain('改完了');
  });

  it('第二次复读就带原因结束，不报完成', async () => {
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOfRepeatLoop();
    };
    const sessionsDir = tempSessionsDir();
    const lines: string[] = [];
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(1);
    expect(calls).toBe(2);
    expect(lines.map(parseLog).filter(isRepeatInterruptEvent)).toHaveLength(2);
    const failure = lines
      .map(parseLog)
      .filter(isErrorEvent)
      .find((event) => event.reason === 'repeat-loop');
    expect(failure?.message).toContain('复读');
    expect(failure?.message).toContain('未完成');
    // 复读的回复都被删掉了，会话里没留下一条「done」。
    expect(sessionText(sessionsDir)).not.toContain('repeat-loop');
    expect(sessionText(sessionsDir)).not.toContain('"text":"done"');
  });
});

describe('收尾催写中文报告', () => {
  const NUDGE_TEXT = '没做完不写状态行，直接调工具接着做，做完再交回。';
  const properReport =
    '已完成修改：cli.ts 加了收尾检查，cli.test.ts 补了单测，四条命令退出码都是 0。';
  const sessionText = (dir: string): string =>
    readdirSync(dir)
      .map((name) => readFileSync(join(dir, name), 'utf8'))
      .join('\n');

  it('英文草稿开头的回复会被催一次，第二次正式报告照常结束', async () => {
    const draft =
      'Need maybe line numbers and exact paths before writing the final answer in Chinese, ' +
      'because the reviewer asked for command output and verification details in the report.';
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(
        message({
          content: [{ type: 'text', text: calls === 1 ? draft : properReport }],
        }),
      );
    };
    const lines: string[] = [];
    const sessionsDir = tempSessionsDir();
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(2);
    const nudges = lines.map(parseLog).filter(isReportNudgeEvent);
    expect(nudges).toHaveLength(1);
    expect(nudges[0].原回复).toBe(draft.slice(0, 80));
    // 催促文案作为用户消息真的进了对话，并写回了会话。
    expect(sessionText(sessionsDir)).toContain(NUDGE_TEXT);
  });

  it('催过一次后再命中也不再催，照常结束', async () => {
    const draft = 'Need final answer in Chinese.';
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(message({ content: [{ type: 'text', text: draft }] }));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir: tempSessionsDir(), log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(2);
    expect(lines.map(parseLog).filter(isReportNudgeEvent)).toHaveLength(1);
  });

  it('中文正式报告不催，直接结束', async () => {
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(message({ content: [{ type: 'text', text: properReport }] }));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir: tempSessionsDir(), log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(1);
    expect(lines.map(parseLog).filter(isReportNudgeEvent)).toHaveLength(0);
  });

  it('中文报告夹着英文命令和路径，不催', async () => {
    const report =
      '已按要求修改 apps/风/src/cli.ts 与 apps/风/src/cli.test.ts 两个文件：新增 report_nudge 日志，并补齐收尾检查的单测。' +
      '验证命令是 npx vitest run apps/风 --coverage=false，另外三条命令也一并跑过，退出码全部为 0，检查全部通过。';
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(message({ content: [{ type: 'text', text: report }] }));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir: tempSessionsDir(), log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(1);
    expect(lines.map(parseLog).filter(isReportNudgeEvent)).toHaveLength(0);
  });

  it('没有中文的英文正文会被催一次', async () => {
    const draft =
      'Done. All four commands passed with exit code zero and no remaining errors in the project.';
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(
        message({ content: [{ type: 'text', text: calls === 1 ? draft : properReport }] }),
      );
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir: tempSessionsDir(), log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(2);
    const nudges = lines.map(parseLog).filter(isReportNudgeEvent);
    expect(nudges).toHaveLength(1);
    expect(nudges[0].原回复).toBe(draft.slice(0, 80));
  });

  it('中文报告带文件名表格、贴的测试输出和路径，不催', async () => {
    const fence = '```';
    const report = [
      '## 报告',
      '',
      '只读任务，没有改文件。`apps/风/src/ptc/` 下各源文件的行数：',
      '',
      '| 文件 | 行数 |',
      '|---|---|',
      '| fake-runtime.ts | 280 |',
      '| quickjs-runtime.ts | 231 |',
      '| run-code.ts | 330 |',
      '| type-declarations.ts | 123 |',
      '',
      '没有同名测试的：fake-runtime.ts、index.ts、mode.ts、types.ts。测试最后几行：',
      '',
      fence,
      ' Test Files  4 passed (4)',
      '      Tests  36 passed (36)',
      '   Duration  1.58s (import 63%, transform 25%, tests 12%, worker 1%)',
      fence,
    ].join('\n');
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(message({ content: [{ type: 'text', text: report }] }));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '只读' },
      { settings, streamFn, sessionsDir: tempSessionsDir(), log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(1);
    expect(lines.map(parseLog).filter(isReportNudgeEvent)).toHaveLength(0);
  });

  it('英文正文里的中文路径不算中文，照样催一次', async () => {
    const draft =
      'All checks passed. Updated D:/repo/feng/数据/我的/项目/风/方案/派活/风少发请求和提高缓存命中.md and committed it.';
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(
        message({ content: [{ type: 'text', text: calls === 1 ? draft : properReport }] }),
      );
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir: tempSessionsDir(), log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(2);
    expect(lines.map(parseLog).filter(isReportNudgeEvent)).toHaveLength(1);
  });
});

describe('早停判定：只说下一步打算不真动手', () => {
  const properReport = '已完成修改：改了 cli.ts，补了单测，命令退出码都是 0，报告写好了。';
  const sessionText = (dir: string): string =>
    readdirSync(dir)
      .map((name) => readFileSync(join(dir, name), 'utf8'))
      .join('\n');

  it('只说打算被补一次后接着干，催促话进会话', async () => {
    const intent = '我先读取任务卡内容，看看里面有什么具体要求';
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(
        message({ content: [{ type: 'text', text: calls === 1 ? intent : properReport }] }),
      );
    };
    const lines: string[] = [];
    const sessionsDir = tempSessionsDir();
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(2);
    const nudges = lines.map(parseLog).filter(isIntentOnlyNudgeEvent);
    expect(nudges).toHaveLength(1);
    expect(nudges[0].attempt).toBe(1);
    expect(nudges[0].limit).toBe(2);
    expect(nudges[0].原回复).toBe(intent.slice(0, 80));
    expect(lines.map(parseLog).filter(isIntentOnlyStopEvent)).toHaveLength(0);
    // 催促文案作为用户消息真的进了对话，并写回了会话。
    expect(sessionText(sessionsDir)).toContain('直接调用工具把这一步做完');
  });

  it('英文进展句只说下一步打算时走催动手，不催写报告', async () => {
    const intent =
      'Now I have a full picture of removeWorktree (it already does prune internally).';
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(
        message({ content: [{ type: 'text', text: calls === 1 ? intent : properReport }] }),
      );
    };
    const lines: string[] = [];
    const sessionsDir = tempSessionsDir();
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(2);
    const events = lines.map(parseLog);
    // 走催动手，不再当成「没交正式报告」去催；追加的也不是旧的催报告文案。
    expect(events.filter(isIntentOnlyNudgeEvent)).toHaveLength(1);
    expect(events.filter(isReportNudgeEvent)).toHaveLength(0);
    const session = sessionText(sessionsDir);
    expect(session).toContain('直接调用工具把这一步做完');
    expect(session).not.toContain('没做完不写状态行，直接调工具接着做，做完再交回。');
  });

  it('正常交报告的回复不被补，也不标记', async () => {
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(message({ content: [{ type: 'text', text: properReport }] }));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir: tempSessionsDir(), log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(1);
    const events = lines.map(parseLog);
    expect(events.filter(isIntentOnlyNudgeEvent)).toHaveLength(0);
    expect(events.filter(isIntentOnlyStopEvent)).toHaveLength(0);
    expect(events.filter(isReportNudgeEvent)).toHaveLength(0);
  });

  it('连续三次只说打算：补满两次后照常结束，并在结果里标明', async () => {
    const intent = '我先读取任务卡内容，看看里面有什么具体要求';
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(message({ content: [{ type: 'text', text: intent }] }));
    };
    const lines: string[] = [];
    const sessionsDir = tempSessionsDir();
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(3); // 首次 + 两次催促
    const events = lines.map(parseLog);
    const nudges = events.filter(isIntentOnlyNudgeEvent);
    expect(nudges).toHaveLength(2);
    expect(nudges.map((event) => event.attempt)).toEqual([1, 2]);
    const stops = events.filter(isIntentOnlyStopEvent);
    expect(stops).toHaveLength(1);
    expect(stops[0].nudges).toBe(2);
    expect(stops[0].reason).toContain('照常结束');
    // 三次只说打算都留在会话里，标明是哪一轮停的。
    expect(sessionText(sessionsDir).split(intent).length - 1).toBe(3);
  });

  it('没做完交回接着读时催动手，不催写报告，会话不结束', async () => {
    const unfinished = '状态：没做完：还需要继续读任务卡里的剩余要求，读完再动手改。';
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(
        message({ content: [{ type: 'text', text: calls === 1 ? unfinished : properReport }] }),
      );
    };
    const lines: string[] = [];
    const sessionsDir = tempSessionsDir();
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(2);
    const events = lines.map(parseLog);
    expect(events.filter(isIntentOnlyNudgeEvent)).toHaveLength(1);
    expect(events.filter(isReportNudgeEvent)).toHaveLength(0);
    // 催促话进了会话，这一轮没有直接收工。
    expect(sessionText(sessionsDir)).toContain('直接调用工具把这一步做完');
  });

  it('没做完交回催满两次仍接着读，记一条停止', async () => {
    const unfinished = '状态：没做完：还需要继续读任务卡里的剩余要求，读完再动手改。';
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(message({ content: [{ type: 'text', text: unfinished }] }));
    };
    const lines: string[] = [];
    const sessionsDir = tempSessionsDir();
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(3); // 首次 + 两次催促
    const events = lines.map(parseLog);
    expect(events.filter(isIntentOnlyNudgeEvent)).toHaveLength(2);
    const stops = events.filter(isIntentOnlyStopEvent);
    expect(stops).toHaveLength(1);
    expect(stops[0].nudges).toBe(2);
  });

  it('真卡住的没做完交回不催', async () => {
    const stalled = '状态：没做完：缺权限，没法继续读和改。';
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(message({ content: [{ type: 'text', text: stalled }] }));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir: tempSessionsDir(), log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(1);
    const events = lines.map(parseLog);
    expect(events.filter(isIntentOnlyNudgeEvent)).toHaveLength(0);
    expect(events.filter(isReportNudgeEvent)).toHaveLength(0);
  });
});

describe('工具调用写成正文', () => {
  const NUDGE_TEXT = '工具调用写成了正文，没有执行，请直接调用工具。';
  const callInText = '明白了，这里要读一下文件：[call name=read] {"path":"a.ts"}，读完再改。';
  const properReport = '已完成修改：读到 a.ts 的内容是「工具执行了」，退出码全都是 0。';
  const sessionText = (dir: string): string =>
    readdirSync(dir)
      .map((name) => readFileSync(join(dir, name), 'utf8'))
      .join('\n');

  it('正文里写着 [call name=…] 时当场追问，第二次真调工具就执行', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'feng-test-'));
    cleanups.push(() => rmSync(cwd, { recursive: true, force: true }));
    writeFileSync(join(cwd, 'a.ts'), '工具执行了\n');
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      if (calls === 1) {
        return streamOf(message({ content: [{ type: 'text', text: callInText }] }));
      }
      if (calls === 2) {
        return streamOf(
          message({
            stopReason: 'toolUse',
            content: [
              { type: 'toolCall', id: 'tc-read', name: 'read', arguments: { path: 'a.ts' } },
            ] as AssistantMessage['content'],
          }),
        );
      }
      return streamOf(message({ content: [{ type: 'text', text: properReport }] }));
    };
    const lines: string[] = [];
    const sessionsDir = tempSessionsDir();
    const code = await runCli(
      { task: '改文件', cwd },
      {
        settings: { ...settings, 工具: { read: true } },
        streamFn,
        sessionsDir,
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    expect(calls).toBe(3);
    const events = lines.map(parseLog);
    const nudges = events.filter(isTextToolCallNudgeEvent);
    expect(nudges).toHaveLength(1);
    expect(nudges[0].attempt).toBe(1);
    expect(nudges[0].limit).toBe(2);
    expect(nudges[0].原回复).toBe(callInText.slice(0, 80));
    expect(events.filter(isTextToolCallStopEvent)).toHaveLength(0);
    // 追问话进了会话，工具也真的执行了，读回来的文件内容留在工具结果里。
    const session = sessionText(sessionsDir);
    expect(session).toContain(NUDGE_TEXT);
    expect(session).toContain('"toolName":"read"');
    expect(session).toContain('工具执行了');
  });

  it('连续三次都是正文：追问两次后第三次照常收尾', async () => {
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(message({ content: [{ type: 'text', text: callInText }] }));
    };
    const lines: string[] = [];
    const sessionsDir = tempSessionsDir();
    const code = await runCli(
      { task: '改文件' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(calls).toBe(3); // 首次 + 两次追问
    const events = lines.map(parseLog);
    expect(events.filter(isTextToolCallNudgeEvent).map((event) => event.attempt)).toEqual([1, 2]);
    const stops = events.filter(isTextToolCallStopEvent);
    expect(stops).toHaveLength(1);
    expect(stops[0].nudges).toBe(2);
    expect(stops[0].reason).toContain('照常收尾');
    const session = sessionText(sessionsDir);
    expect(session.split(NUDGE_TEXT).length - 1).toBe(2);
    // 三次正文都留在会话里（正文里的 JSON 引号在会话文件里转义过，按工具调用写法计数）。
    expect(session.split('[call name=read]').length - 1).toBe(3);
  });
});

describe('系统提示词', () => {
  // 项目规则（工作目录沿路的 AGENTS.md）另有用例覆盖；这里只验清单拼出来的那几段，不读真仓库的规则。
  const noProjectRules = { readProjectRules: () => EMPTY_PROJECT_RULES };
  const prompt = (text: string) => ({
    text,
    sections: [{ 名称: '规矩', 文件: 'D:/x/规矩.txt', 字数: text.length }],
    digest: `d-${text.length}`,
  });
  const leadingSystem = (context: { messages: readonly unknown[] }) =>
    context.messages[0] as { role?: string; content?: unknown };
  const sessionEventOf = (lines: string[]) =>
    lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((e) => e.type === 'session');

  it('新开会话：照清单拼的提示词放进开头的系统消息，日志写版本号和段落', async () => {
    const sessionsDir = tempSessionsDir();
    const systems: unknown[] = [];
    const streamFn: StreamFn = (_model, context) => {
      systems.push(leadingSystem(context));
      return streamOf(message());
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '干活' },
      {
        settings,
        streamFn,
        sessionsDir,
        loadSystemPrompt: () => prompt('删东西进回收站。'),
        ...noProjectRules,
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    expect(systems[0]).toMatchObject({ role: 'system', content: '删东西进回收站。' });
    const event = sessionEventOf(lines);
    expect(event?.systemPrompt).toMatchObject({ chars: 8, sections: ['规矩'] });
    expect((event?.systemPrompt as { digest: string }).digest).toMatch(/^[0-9a-f]{12}$/);
    // 会话文件第一行就是这条系统消息，续接时原样拿回来。
    const first = JSON.parse(
      readFileSync(join(sessionsDir, readdirSync(sessionsDir)[0]), 'utf8').split('\n')[0],
    ) as { role: string; content: string };
    expect(first).toMatchObject({ role: 'system', content: '删东西进回收站。' });
  });

  it('续接会话沿用开头那份，不重新拼：提示词改了也不打掉缓存', async () => {
    const sessionsDir = tempSessionsDir();
    const firstLines: string[] = [];
    await runCli(
      { task: '第一轮' },
      {
        settings,
        streamFn: () => streamOf(message()),
        sessionsDir,
        loadSystemPrompt: () => prompt('旧规矩'),
        ...noProjectRules,
        log: (line) => firstLines.push(line),
      },
    );
    const id = String(sessionEventOf(firstLines)?.id);

    const loader = vi.fn(() => prompt('新规矩'));
    const systems: unknown[] = [];
    const resumedLines: string[] = [];
    const code = await runCli(
      { task: '第二轮', session: id },
      {
        settings,
        streamFn: (_model, context) => {
          systems.push(leadingSystem(context));
          return streamOf(message());
        },
        sessionsDir,
        loadSystemPrompt: loader,
        ...noProjectRules,
        log: (line) => resumedLines.push(line),
      },
    );

    expect(code).toBe(0);
    expect(loader).not.toHaveBeenCalled();
    expect(systems[0]).toMatchObject({ role: 'system', content: '旧规矩' });
    expect(sessionEventOf(resumedLines)?.systemPrompt).toMatchObject({ chars: 3, resumed: true });
  });

  it('拼提示词出错就不开工，也不留会话文件', async () => {
    const sessionsDir = tempSessionsDir();
    const streamFn = vi.fn(() => streamOf(message()));
    await expect(
      runCli(
        { task: '干活' },
        {
          settings,
          streamFn,
          sessionsDir,
          loadSystemPrompt: () => {
            throw new Error('系统提示词缺一段：「派活固定规矩」的文件不存在');
          },
          log: () => undefined,
        },
      ),
    ).rejects.toThrow('系统提示词缺一段');
    expect(streamFn).not.toHaveBeenCalled();
    expect(readdirSync(sessionsDir)).toHaveLength(0);
  });
});

describe('请求上限', () => {
  /** 每次都调一个不存在的工具，参数各不相同，免得被当成工具调用死循环。 */
  function toolCall(n: number): AssistantMessage {
    return message({
      stopReason: 'toolUse',
      content: [
        { type: 'toolCall', id: `tc-${n}`, name: 'progress-tool', arguments: { n } },
      ] as AssistantMessage['content'],
    });
  }
  const small: Settings = { ...settings, 请求上限: { 收尾提醒: 2, 停下: 4 } };

  it('到点先提醒收尾、再要求停手；照做写了报告就照常结束', async () => {
    const contexts: string[] = [];
    const streamFn: StreamFn = (_model, context) => {
      const text = JSON.stringify(context.messages ?? []);
      contexts.push(text);
      return streamOf(
        text.includes('不要再调用工具')
          ? message({ content: [{ type: 'text', text: '交回报告：做到第四步，还差验证。' }] })
          : toolCall(contexts.length),
      );
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '改文件' },
      {
        settings: small,
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    expect(contexts).toHaveLength(5);
    expect(contexts[2]).toContain('已用 2 次请求，上限是 4 次');
    const levels = lines
      .map(parseLog)
      .flatMap((event) => (event.type === 'request_budget' ? [event.level] : []));
    expect(levels).toEqual(['收尾提醒', '停下']);
  });

  it('收尾提醒那轮已经是最终回复：只记日志，不再插提醒、不多起一轮', async () => {
    const contexts: string[] = [];
    const finalReport = '状态：做完。已查明原因，改了两处，跑了单测。';
    const streamFn: StreamFn = (_model, context) => {
      contexts.push(JSON.stringify(context.messages ?? []));
      return contexts.length === 2
        ? streamOf(message({ content: [{ type: 'text', text: finalReport }] }))
        : streamOf(toolCall(contexts.length));
    };
    const lines: string[] = [];
    const sessionsDir = tempSessionsDir();
    const code = await runCli(
      { task: '改文件' },
      { settings: small, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(contexts).toHaveLength(2);
    const levels = lines
      .map(parseLog)
      .flatMap((event) => (event.type === 'request_budget' ? [event.level] : []));
    expect(levels).toEqual(['收尾提醒']);
    // 会话里没插那条提醒，最后一条助手消息就是那条完整交回。
    const saved = readFileSync(join(sessionsDir, readdirSync(sessionsDir)[0]), 'utf8');
    expect(saved).not.toContain('已用 2 次请求');
    const last = saved
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as { role: string; content: unknown })
      .at(-1);
    expect(last?.role).toBe('assistant');
    expect(JSON.stringify(last?.content)).toContain('已查明原因，改了两处');
  });

  it('收尾提醒那轮还在调工具：照旧插一次提醒，只插一次', async () => {
    const contexts: string[] = [];
    const streamFn: StreamFn = (_model, context) => {
      contexts.push(JSON.stringify(context.messages ?? []));
      return contexts.length === 3
        ? streamOf(
            message({
              content: [{ type: 'text', text: '状态：做完。已查明原因，改了两处，跑了单测。' }],
            }),
          )
        : streamOf(toolCall(contexts.length));
    };
    const lines: string[] = [];
    const sessionsDir = tempSessionsDir();
    const code = await runCli(
      { task: '改文件' },
      { settings: small, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(contexts).toHaveLength(3);
    expect(contexts[2]).toContain('已用 2 次请求，上限是 4 次');
    expect(contexts[2].split('已用 2 次请求')).toHaveLength(2);
    const saved = readFileSync(join(sessionsDir, readdirSync(sessionsDir)[0]), 'utf8');
    expect(saved.split('已用 2 次请求')).toHaveLength(2);
    const levels = lines
      .map(parseLog)
      .flatMap((event) => (event.type === 'request_budget' ? [event.level] : []));
    expect(levels).toEqual(['收尾提醒']);
  });

  it('要求停手后还接着调工具，再过 3 次就强行结束、不报完成', async () => {
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(toolCall(calls));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '改文件' },
      {
        settings: small,
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(1);
    expect(calls).toBe(7);
    const failure = lines
      .map(parseLog)
      .filter(isErrorEvent)
      .find((event) => event.reason === 'request-budget');
    expect(failure?.message).toContain('没做完');
  });
});

describe('模型环境变量接入', () => {
  it('四个变量齐全时按覆盖后的模型和密钥请求，日志与会话都不泄露密钥', async () => {
    const secret = 'env-secret-must-not-leak';
    const lines: string[] = [];
    const sessionsDir = tempSessionsDir();
    let seenModel: Parameters<StreamFn>[0] | undefined;
    let keyMatched = false;
    const streamFn: StreamFn = (model, _context, options) => {
      seenModel = model;
      keyMatched = options?.apiKey === secret;
      throw new Error(`上游请求失败：${secret}`);
    };

    const code = await runCli(
      { task: '检查模型覆盖' },
      {
        settings,
        env: {
          [FENG_MODEL_ENV.api]: 'openai-completions',
          [FENG_MODEL_ENV.baseUrl]: 'https://example.invalid/v1',
          [FENG_MODEL_ENV.model]: 'custom-model',
          [FENG_MODEL_ENV.apiKey]: secret,
        },
        streamFn,
        sessionsDir,
        log: (line) => lines.push(line),
        // 每次都抛错会走空回复重发，退避不真等。
        sleepFn: () => Promise.resolve(),
      },
    );

    expect(code).toBe(1);
    expect(seenModel).toMatchObject({
      id: 'custom-model',
      api: 'openai-completions',
      provider: 'custom',
      baseUrl: 'https://example.invalid/v1',
      maxTokens: 16000,
    });
    expect(keyMatched).toBe(true);
    const output = lines.join('\n');
    const session = readdirSync(sessionsDir)
      .map((name) => readFileSync(join(sessionsDir, name), 'utf8'))
      .join('\n');
    expect(output).not.toContain(secret);
    expect(session).not.toContain(secret);
    expect(output).toContain('[已脱敏]');
  });

  it('免密启动（环境变量给了空密钥）把占位常量交给模型客户端，且不报缺密钥', async () => {
    let seenKey: unknown = 'unset';
    let seenModel: Parameters<StreamFn>[0] | undefined;
    const streamFn: StreamFn = (model, _context, options) => {
      seenModel = model;
      seenKey = options?.apiKey;
      return streamOf(message({ api: model.api, provider: model.provider, model: model.id }));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '检查免密启动' },
      {
        settings,
        env: {
          [FENG_MODEL_ENV.api]: 'openai-completions',
          [FENG_MODEL_ENV.baseUrl]: 'http://127.0.0.1:11434/v1',
          [FENG_MODEL_ENV.model]: 'llama3',
          [FENG_MODEL_ENV.apiKey]: '',
        },
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    expect(seenModel).toMatchObject({
      id: 'llama3',
      api: 'openai-completions',
      provider: 'custom',
    });
    expect(seenKey).toBe(KEYLESS_API_KEY);
    expect(lines[0]).not.toContain(FENG_MODEL_ENV.apiKey);
    for (const line of lines) expect(() => parseLog(line)).not.toThrow();
  });

  it('风自己设置没填密钥且不走免密时不替换占位常量', async () => {
    let seenKey: unknown = 'unset';
    const noKeySettings: Settings = { ...settings, 模型: { ...settings.模型, 密钥: '' } };
    const streamFn: StreamFn = (_model, _context, options) => {
      seenKey = options?.apiKey;
      return streamOf(message());
    };
    const code = await runCli(
      { task: '检查自带空密钥' },
      {
        settings: noKeySettings,
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: () => undefined,
      },
    );
    expect(code).toBe(0);
    expect(seenKey).not.toBe(KEYLESS_API_KEY);
  });

  it('缺一个变量时第一行说明原因，仍按设置里的模型请求', async () => {
    const secret = 'env-secret-must-not-leak';
    const lines: string[] = [];
    const sessionsDir = tempSessionsDir();
    let seenModel: Parameters<StreamFn>[0] | undefined;
    const streamFn: StreamFn = (model) => {
      seenModel = model;
      return streamOf(message({ api: model.api, provider: model.provider, model: model.id }));
    };

    const code = await runCli(
      { task: '检查缺变量回退' },
      {
        settings,
        env: {
          [FENG_MODEL_ENV.api]: 'openai-completions',
          [FENG_MODEL_ENV.baseUrl]: 'https://example.invalid/v1',
          [FENG_MODEL_ENV.apiKey]: secret,
        },
        streamFn,
        sessionsDir,
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    expect(lines[0]).toContain(FENG_MODEL_ENV.model);
    expect(seenModel).toMatchObject({
      id: settings.模型.模型名,
      api: settings.模型.接口,
      provider: settings.模型.服务,
      maxTokens: settings.模型.单次最多输出,
    });
    const output = lines.join('\n');
    const session = readdirSync(sessionsDir)
      .map((name) => readFileSync(join(sessionsDir, name), 'utf8'))
      .join('\n');
    expect(output).not.toContain(secret);
    expect(session).not.toContain(secret);
  });
});

/** 命令行发出去的一条任务中心命令：和 plugins/task-board 认的形状一样。 */
interface TaskCommand {
  pluginId: string;
  event: string;
  payload: {
    op: string;
    action: string;
    actor: { role: string; memberId: string };
    input: Record<string, unknown>;
    requestId: string;
  };
}

/** 任务中心回执：和在线 task-board、直写桥同一形状（整个桥都成功或都失败）。 */
function taskReply(
  sent: TaskCommand,
  reply: { ok: boolean; error: string } = { ok: true, error: '' },
  extra: Record<string, unknown> = {},
): unknown {
  return {
    states: {
      'task-board/state': {
        state: {
          center: {
            lastResult: {
              requestId: sent.payload.requestId,
              action: sent.payload.action,
              ok: reply.ok,
              error: reply.error,
              ...extra,
            },
          },
        },
      },
    },
  };
}

/** 假的 git：默认什么也读不到（交回就按没改动交），需要的用例自己给每条命令的输出。 */
function fakeGit(
  outputs: (args: string[]) => string | undefined = () => undefined,
): (args: string[]) => Promise<string | undefined> {
  return (args) => Promise.resolve(outputs(args));
}

/** 假的任务中心桥：记下每条命令，回一份和直写桥同形状的回执。 */
function fakeTaskBridge(reply: { ok: boolean; error: string } = { ok: true, error: '' }): {
  calls: TaskCommand[];
  sendCommand: (command: unknown) => Promise<unknown>;
} {
  const calls: TaskCommand[] = [];
  return {
    calls,
    sendCommand(command: unknown): Promise<unknown> {
      const sent = command as TaskCommand;
      calls.push(sent);
      return Promise.resolve(taskReply(sent, reply));
    },
  };
}

/** 请求一发出就报的那条动静（等模型回话、带 activity）：每次模型请求都发，不是这件事走到哪的动作。 */
function isTurnBeat(call: TaskCommand): boolean {
  return (
    call.payload.action === 'heartbeat' &&
    call.payload.input['activity'] === true &&
    call.payload.input['doing'] === '等模型回话'
  );
}

/** 发出的命令按先后列，去掉每次请求开始那条动静。 */
function taskCalls(calls: readonly TaskCommand[]): TaskCommand[] {
  return calls.filter((call) => !isTurnBeat(call));
}

/** 发出的动作按先后列，去掉每次请求开始那条动静。 */
function actionsOf(calls: readonly TaskCommand[]): string[] {
  return calls.filter((call) => !isTurnBeat(call)).map((call) => call.payload.action);
}

/** 桥收到的任务动作，去掉工具跑完立刻发的那条平安：那不是任务动作。 */
function taskActionsOf(bridge: { calls: TaskCommand[] }): string[] {
  return bridge.calls.map((call) => call.payload.action).filter((action) => action !== 'heartbeat');
}

/** 假的 process：记下注册的关停监听，测试里 emit 一下就当系统发了信号。 */
function fakeSignalSource(): {
  source: SignalSource;
  emit: (signal: 'SIGINT' | 'SIGTERM' | 'SIGHUP' | 'SIGBREAK') => void;
  listenerCount: (signal: string) => number;
} {
  const registered = new Map<string, Set<() => void>>();
  return {
    source: {
      on(event: string, listener: () => void): unknown {
        const set = registered.get(event) ?? new Set<() => void>();
        set.add(listener);
        registered.set(event, set);
        return undefined;
      },
      off(event: string, listener: () => void): unknown {
        registered.get(event)?.delete(listener);
        return undefined;
      },
    },
    emit(signal) {
      for (const listener of [...(registered.get(signal) ?? [])]) listener();
    },
    listenerCount: (signal) => registered.get(signal)?.size ?? 0,
  };
}

/** 等条件成立：用来等 runCli 真的走到某一步，信号要在这之后才发。 */
async function waitFor(check: () => boolean, ms = 2_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('等太久了');
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

/** 一直挂着的流：发信号时这一轮还没结束，测试自己决定什么时候放它走。 */
function gatedStream(): { streamFn: StreamFn; release: (final: AssistantMessage) => void } {
  let release: (final: AssistantMessage) => void = () => undefined;
  const gate = new Promise<AssistantMessage>((resolve) => {
    release = resolve;
  });
  const streamFn: StreamFn = () => {
    const stream = createAssistantMessageEventStream();
    void gate.then((final) => {
      stream.push({ type: 'start', partial: message({ content: [], stopReason: 'stop' }) });
      stream.push({ type: 'done', reason: 'stop', message: final });
    });
    return stream;
  };
  return { streamFn, release };
}

/** 假的任务中心管道：linked 为假就是风没开（连不上）；给了 acceptToken 就只认这一个令牌，别的当场回「令牌不对」。 */
function fakeTaskPipe(
  options: {
    linked?: boolean;
    reject?: (command: TaskCommand) => Error | undefined;
    acceptToken?: string;
  } = {},
): {
  connectTaskPipe: (path: string, token?: string) => Promise<TaskPipeLink>;
  sent: TaskCommand[];
  paths: string[];
  tokens: string[];
  closedCount: () => number;
} {
  const sent: TaskCommand[] = [];
  const paths: string[] = [];
  const tokens: string[] = [];
  let closed = 0;
  const connectTaskPipe = (path: string, token = ''): Promise<TaskPipeLink> => {
    paths.push(path);
    tokens.push(token);
    if (options.linked === false) return Promise.reject(new Error('连不上风的任务中心管道'));
    if (options.acceptToken !== undefined && token !== options.acceptToken) {
      return Promise.reject(new Error('令牌不对'));
    }
    return Promise.resolve({
      sendCommand(command: unknown): Promise<unknown> {
        const sentCommand = command as TaskCommand;
        sent.push(sentCommand);
        const failure = options.reject?.(sentCommand);
        if (failure !== undefined) return Promise.reject(failure);
        return Promise.resolve(taskReply(sentCommand));
      },
      close(): void {
        closed += 1;
      },
    });
  };
  return { connectTaskPipe, sent, paths, tokens, closedCount: () => closed };
}

/** 这根测试管道的名字编号：一个文件里起过几根，免得重名。 */
let pipeSequence = 0;

/** 起一根真的说任务中心协议的命名管道服务端，验真的连管道那一段。 */
async function startTaskPipeServer(): Promise<{
  path: string;
  received: TaskCommand[];
  close: () => Promise<void>;
}> {
  const received: TaskCommand[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim() === '') continue;
        const message = JSON.parse(line) as { id: string; command: TaskCommand };
        received.push(message.command);
        socket.write(
          `${JSON.stringify({ protocol: TASK_MCP_PROTOCOL, id: message.id, ok: true, result: taskReply(message.command) })}\n`,
        );
      }
    });
    socket.on('error', () => undefined);
  });
  const path = taskMcpPipeName(`cli-test-${process.pid}-${(pipeSequence += 1)}`);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      server.off('error', reject);
      resolve();
    });
  });
  return {
    path,
    received,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('命令行挂任务中心', () => {
  const replyOf = (text: string): AssistantMessage =>
    message({ content: [{ type: 'text', text }] });

  /** 带 --task-id 跑一轮；streamFn、桥、日志按这件的需要给。 */
  const runWithTask = (
    args: { taskId?: string; who?: string; cwd?: string },
    options: {
      streamFn: StreamFn;
      settings?: Settings;
      taskBridge?: ReturnType<typeof fakeTaskBridge>;
      connectTaskPipe?: (path: string, token?: string) => Promise<TaskPipeLink>;
      ensureBase?: (dataRoot: string) => Promise<{ address: { token: string } } | null>;
      openDirectTaskBridge?: (dataDir: string) => Promise<ReturnType<typeof fakeTaskBridge>>;
      env?: Record<string, string>;
      log?: (line: string) => void;
      signalSource?: SignalSource;
      exit?: (code: number) => void;
      shutdownTimeoutMs?: number;
      killDetachedChildren?: () => void;
      timeoutMs?: number;
      mode?: string;
      ptcRuntime?: PtcRuntime;
      setIntervalFn?: typeof globalThis.setInterval;
      clearIntervalFn?: typeof globalThis.clearInterval;
      sleepFn?: (ms: number) => Promise<void>;
      gitRun?: (args: string[]) => Promise<string | undefined>;
      prepareWorkspace?: (
        taskId: string,
        task: Record<string, unknown>,
      ) => Promise<{ path?: string; cwd?: string; error?: string } | undefined>;
    },
  ): Promise<number> =>
    runCli(
      { task: '改一行', ...args },
      {
        settings: options.settings ?? settings,
        streamFn: options.streamFn,
        sessionsDir: tempSessionsDir(),
        log: options.log ?? (() => undefined),
        ...(options.taskBridge === undefined ? {} : { taskBridge: options.taskBridge }),
        ...(options.connectTaskPipe === undefined
          ? {}
          : { connectTaskPipe: options.connectTaskPipe }),
        ...(options.ensureBase === undefined ? {} : { ensureBase: options.ensureBase }),
        ...(options.openDirectTaskBridge === undefined
          ? {}
          : { openDirectTaskBridge: options.openDirectTaskBridge }),
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(options.signalSource === undefined ? {} : { signalSource: options.signalSource }),
        ...(options.exit === undefined ? {} : { exit: options.exit }),
        ...(options.shutdownTimeoutMs === undefined
          ? {}
          : { shutdownTimeoutMs: options.shutdownTimeoutMs }),
        ...(options.killDetachedChildren === undefined
          ? {}
          : { killDetachedChildren: options.killDetachedChildren }),
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        ...(options.mode === undefined ? {} : { mode: options.mode }),
        ...(options.ptcRuntime === undefined ? {} : { ptcRuntime: options.ptcRuntime }),
        ...(options.setIntervalFn === undefined ? {} : { setIntervalFn: options.setIntervalFn }),
        ...(options.clearIntervalFn === undefined
          ? {}
          : { clearIntervalFn: options.clearIntervalFn }),
        ...(options.sleepFn === undefined ? {} : { sleepFn: options.sleepFn }),
        // 交回前那条 git 采集在单测里走假命令，别去读真仓库。
        gitRun: options.gitRun ?? fakeGit(),
        ...(options.prepareWorkspace === undefined
          ? {}
          : { prepareWorkspace: options.prepareWorkspace }),
      },
    );

  it('等模型回话也算动静：请求一发出就报一次带 activity 的心跳，首个事件超时重发时只报平安不带 activity', async () => {
    const bridge = fakeTaskBridge();
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      // 第一炮一个流事件都不给，等看门狗掐掉重发；重发那次正常回话。
      if (calls === 1) return createAssistantMessageEventStream();
      return streamOf(replyOf('状态：做完'));
    };
    const lines: string[] = [];
    const code = await runWithTask(
      { taskId: 't12' },
      { streamFn, taskBridge: bridge, timeoutMs: 10, log: (line) => lines.push(line) },
    );
    expect(code).toBe(0);
    expect(calls).toBe(2);
    const activity = bridge.calls.filter(
      (call) => call.payload.action === 'heartbeat' && call.payload.input.activity === true,
    );
    // 只在请求开始（turn_start）带 activity；看门狗重发同一请求时只报平安，
    // 不然同一拍刚报的预警会被任务中心当成有了动静清掉。
    expect(activity).toHaveLength(1);
    expect(activity[0]?.payload.input.doing).toBe('等模型回话');
    const beats = bridge.calls.filter((call) => call.payload.action === 'heartbeat');
    expect(beats.length).toBeGreaterThan(activity.length);
    // 重发那一下记一行日志，且不算出错
    expect(
      lines.some(
        (line) => line.includes('"reason":"first-event-timeout"') && line.includes('"attempt":1'),
      ),
    ).toBe(true);
    expect(
      lines.some(
        (line) =>
          line.includes('"reason":"first-event-timeout"') &&
          line.includes('"attempt":1') &&
          line.includes('"type":"error"'),
      ),
    ).toBe(false);
  });

  it('带 --task-id 开工标在做，做完交回', async () => {
    const bridge = fakeTaskBridge();
    const code = await runWithTask(
      { taskId: 't12', who: '小风' },
      {
        streamFn: () => streamOf(replyOf(['状态：做完', '报告：改好了，测试过了'].join('\n'))),
        taskBridge: bridge,
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit']);
    for (const call of bridge.calls) {
      expect(call.pluginId).toBe('task-board');
      expect(call.event).toBe('task-board/command');
      expect(call.payload.op).toBe('center');
      expect(call.payload.requestId).not.toBe('');
    }
    const [start, submit] = taskCalls(bridge.calls);
    expect(start?.payload.actor).toEqual({ role: 'scheduler', memberId: '小风' });
    expect(start?.payload.input).toMatchObject({ taskId: 't12', who: '小风' });
    expect(submit?.payload.actor).toEqual({ role: 'dispatcher', memberId: '小风' });
    expect(submit?.payload.input).toMatchObject({ taskId: 't12', changedFiles: [] });
  });

  it('没做完标卡住，原因写冒号后那段', async () => {
    const bridge = fakeTaskBridge();
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () =>
          streamOf(replyOf(['状态：没做完：没有权限改配置', '详情见会话记录'].join('\n'))),
        taskBridge: bridge,
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'stuck']);
    expect(taskCalls(bridge.calls)[1]?.payload.actor).toEqual({
      role: 'dispatcher',
      memberId: 'feng',
    });
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      reason: '没有权限改配置',
    });
  });

  it('状态：已完成认作做完', async () => {
    const bridge = fakeTaskBridge();
    const code = await runWithTask(
      { taskId: 't12', who: '小风' },
      {
        streamFn: () => streamOf(replyOf(['状态：已完成', '报告：改好了，测试过了'].join('\n'))),
        taskBridge: bridge,
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit']);
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      summary: '状态：已完成',
    });
  });

  it('状态：完成也认作做完', async () => {
    const bridge = fakeTaskBridge();
    const code = await runWithTask(
      { taskId: 't12', who: '小风' },
      {
        streamFn: () => streamOf(replyOf(['状态：完成', '报告：改好了，测试过了'].join('\n'))),
        taskBridge: bridge,
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit']);
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      summary: '状态：完成',
    });
  });

  it('状态：未完成：原因认作没做完并带原因', async () => {
    const bridge = fakeTaskBridge();
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () =>
          streamOf(replyOf(['状态：未完成：没有权限改配置', '详情见会话记录'].join('\n'))),
        taskBridge: bridge,
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'stuck']);
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      reason: '没有权限改配置',
    });
  });

  it('状态后面是别的字照旧标卡住', async () => {
    const bridge = fakeTaskBridge();
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf(['状态：知道', '详情见会话记录'].join('\n'))),
        taskBridge: bridge,
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'stuck']);
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      reason: '状态：知道',
    });
  });

  it('没写状态行标卡住，原因附上回复前 200 字', async () => {
    const bridge = fakeTaskBridge();
    const reply =
      '本次改动涉及配置文件、接口层和单元测试，已核对逻辑并补充了边界用例，' +
      '另外还检查了异常分支、日志格式和超时处理，'.repeat(10);
    const code = await runWithTask(
      { taskId: 't12' },
      { streamFn: () => streamOf(replyOf(reply)), taskBridge: bridge },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'stuck']);
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      reason: `交回没写状态行，请主助手看会话记录：${reply.slice(0, 200)}`,
    });
  });

  it('额度用完：只请求一次就停手，卡住原因写明额度用完和原始报错，不报没写状态行', async () => {
    const bridge = fakeTaskBridge();
    let calls = 0;
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => {
          calls += 1;
          return streamOf(
            message({
              stopReason: 'error',
              errorMessage: '429 RESOURCE_EXHAUSTED: You exceeded your current quota',
              content: [{ type: 'thinking', thinking: 'x' }],
            }),
            'error',
          );
        },
        taskBridge: bridge,
        sleepFn: () => Promise.resolve(),
      },
    );

    expect(code).not.toBeUndefined();
    expect(calls).toBe(1);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'stuck']);
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      reason: '模型额度用完：429 RESOURCE_EXHAUSTED: You exceeded your current quota',
    });
  });

  it('连不上模型：退避两次后停手，卡住原因写明连不上模型', async () => {
    const bridge = fakeTaskBridge();
    let calls = 0;
    await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => {
          calls += 1;
          return streamOf(
            message({
              stopReason: 'error',
              errorMessage: 'Connection error: fetch failed ECONNREFUSED',
              content: [{ type: 'thinking', thinking: 'x' }],
            }),
            'error',
          );
        },
        taskBridge: bridge,
        sleepFn: () => Promise.resolve(),
      },
    );

    expect(calls).toBe(3);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'stuck']);
    expect(String(taskCalls(bridge.calls)[1]?.payload.input.reason)).toBe(
      '连不上模型：Connection error: fetch failed ECONNREFUSED',
    );
  });

  it('前言在前、状态行在中段认作做完', async () => {
    const bridge = fakeTaskBridge();
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () =>
          streamOf(
            replyOf(
              [
                'All verified. Final report in Chinese…',
                '提交号：abc1234',
                '状态：做完',
                '报告：改好了，测试过了',
              ].join('\n'),
            ),
          ),
        taskBridge: bridge,
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit']);
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      summary: '状态：做完',
    });
  });

  it('状态行带 Markdown 加粗认作做完', async () => {
    const bridge = fakeTaskBridge();
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () =>
          streamOf(replyOf(['先说结论。', '**状态：做完**', '提交号：def5678'].join('\n'))),
        taskBridge: bridge,
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit']);
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      summary: '状态：做完',
    });
  });

  it('Status：做完认作交回', async () => {
    const bridge = fakeTaskBridge();
    const code = await runWithTask(
      { taskId: 't12', who: '小风' },
      {
        streamFn: () => streamOf(replyOf(['Status：做完', '报告：改好了，测试过了'].join('\n'))),
        taskBridge: bridge,
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit']);
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      summary: '状态：做完',
    });
  });

  it('**Status**: 做完认作交回', async () => {
    const bridge = fakeTaskBridge();
    const code = await runWithTask(
      { taskId: 't12', who: '小风' },
      {
        streamFn: () =>
          streamOf(replyOf(['**Status**: 做完', '报告：改好了，测试过了'].join('\n'))),
        taskBridge: bridge,
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit']);
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      summary: '状态**: 做完',
    });
  });

  it('**状态**：做完认作交回', async () => {
    const bridge = fakeTaskBridge();
    const code = await runWithTask(
      { taskId: 't12', who: '小风' },
      {
        streamFn: () => streamOf(replyOf(['**状态**：做完', '报告：改好了，测试过了'].join('\n'))),
        taskBridge: bridge,
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit']);
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      summary: '状态**：做完',
    });
  });

  it('status: 没做完：缺数据认作卡住并带原因', async () => {
    const bridge = fakeTaskBridge();
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf(['status: 没做完：缺数据', '详情见会话记录'].join('\n'))),
        taskBridge: bridge,
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'stuck']);
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      reason: '缺数据',
    });
  });

  it('独立工作副本按 git 采集改了哪些文件和提交号', async () => {
    const bridge = fakeTaskBridge();
    let heads = 0;
    const gitRun = fakeGit((args) => {
      const key = args.join(' ');
      // 独立工作副本：git 目录和公共目录不是同一个，git 读出来的只有这一件自己的改动。
      if (key === 'rev-parse --git-dir') return '.git/worktrees/wt-feng\n';
      if (key === 'rev-parse --git-common-dir') return '.git\n';
      if (key === 'rev-parse HEAD') {
        heads += 1;
        return heads === 1 ? 'base111\n' : 'head222\n';
      }
      if (key === 'rev-parse --abbrev-ref HEAD') return 'wt/feng\n';
      if (key === 'diff --name-only base111..head222') return 'apps/风/src/cli.ts\n';
      if (key === 'status --porcelain --untracked-files=all') {
        return ' M apps/风/src/cli.ts\n?? apps/风/src/cli.test.ts\n';
      }
      return undefined;
    });
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        taskBridge: bridge,
        gitRun,
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit']);
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      commit: 'head222',
      branch: 'wt/feng',
      changedFiles: ['apps/风/src/cli.test.ts', 'apps/风/src/cli.ts'],
    });
  });

  it('共享主仓只报本会话写过的文件，别人的改动和提交不算', async () => {
    const bridge = fakeTaskBridge();
    const cwd = tempSessionsDir();
    const gitRun = fakeGit((args) => {
      const key = args.join(' ');
      // 共享主仓：git 目录和公共目录是同一个。status 和 diff 里混着别的成员的活。
      if (key === 'rev-parse --git-dir') return '.git\n';
      if (key === 'rev-parse --git-common-dir') return '.git\n';
      if (key === 'rev-parse HEAD') return 'head222\n';
      if (key === 'rev-parse --abbrev-ref HEAD') return 'main\n';
      if (key === 'diff --name-only base111..head222') return 'plugins/task-board/center.mjs\n';
      if (key === 'status --porcelain --untracked-files=all') {
        return ' M plugins/canvas/client/ui/canvas.css\n?? tests/unit/canvas-paste.test.ts\n';
      }
      return undefined;
    });
    let turns = 0;
    const streamFn: StreamFn = () => {
      turns += 1;
      if (turns === 1) {
        return streamOf(
          message({
            stopReason: 'toolUse',
            content: [
              {
                type: 'toolCall',
                id: 'tc-1',
                name: 'write',
                arguments: { path: 'src/b.ts', content: 'b\n' },
              },
              {
                type: 'toolCall',
                id: 'tc-2',
                name: 'write',
                arguments: { path: 'src/a.ts', content: 'a\n' },
              },
            ] as AssistantMessage['content'],
          }),
        );
      }
      return streamOf(replyOf('状态：做完，写了两个文件'));
    };
    const code = await runWithTask(
      { taskId: 't12', cwd },
      {
        streamFn,
        taskBridge: bridge,
        gitRun,
        // 让 write 真跑一遍（写到临时工作目录里），参数里的 path 就是模型给的那个。
        settings: { ...settings, 工具: { write: true } },
      },
    );

    expect(code).toBe(0);
    // 工具跑完会立刻报一条平安（刷真动静），任务动作只算开工和交回这两条。
    expect(taskActionsOf(bridge)).toEqual(['startBySelf', 'submit']);
    const submit = bridge.calls.find((call) => call.payload.action === 'submit');
    expect(submit?.payload.input).toMatchObject({
      taskId: 't12',
      // 提交号和分支照样带上：本会话写的文件和落在哪个提交上由验收去对。
      commit: 'head222',
      branch: 'main',
      changedFiles: ['src/a.ts', 'src/b.ts'],
    });
  });

  it('工作目录自己就在系统临时目录里：同目录写文件照常进改动清单', async () => {
    const bridge = fakeTaskBridge();
    const cwd = tempSessionsDir();
    const inside = join(cwd, 'debug.mjs');
    let turns = 0;
    const streamFn: StreamFn = () => {
      turns += 1;
      if (turns === 1) {
        return streamOf(
          message({
            stopReason: 'toolUse',
            content: [
              {
                type: 'toolCall',
                id: 'tc-1',
                name: 'write',
                arguments: { path: inside, content: 'debug\n' },
              },
            ] as AssistantMessage['content'],
          }),
        );
      }
      return streamOf(replyOf('状态：做完'));
    };
    const code = await runWithTask(
      { taskId: 't12', cwd },
      {
        streamFn,
        taskBridge: bridge,
        gitRun: fakeGit((args) => {
          const key = args.join(' ');
          if (key === 'rev-parse --git-dir') return '.git\n';
          if (key === 'rev-parse --git-common-dir') return '.git\n';
          if (key === 'rev-parse HEAD') return 'head222\n';
          if (key === 'rev-parse --abbrev-ref HEAD') return 'main\n';
          return undefined;
        }),
        settings: { ...settings, 工具: { write: true } },
      },
    );

    expect(code).toBe(0);
    const submit = bridge.calls.find((call) => call.payload.action === 'submit');
    expect(submit?.payload.input.changedFiles).toEqual(['debug.mjs']);
  });

  it('系统临时目录里的调试脚本不进改动清单，仓库外其他绝对路径照旧进', async () => {
    const bridge = fakeTaskBridge();
    // 工作目录放在系统临时目录外：这样临时目录里的调试脚本才会被当成「仓库外」丢掉。
    const cwd = mkdtempSync(join(dirname(realpathSync.native(tmpdir())), 'feng-cli-cwd-'));
    cleanups.push(() => rmSync(cwd, { recursive: true, force: true }));
    const gitRun = fakeGit((args) => {
      const key = args.join(' ');
      if (key === 'rev-parse --git-dir') return '.git\n';
      if (key === 'rev-parse --git-common-dir') return '.git\n';
      if (key === 'rev-parse HEAD') return 'head222\n';
      if (key === 'rev-parse --abbrev-ref HEAD') return 'main\n';
      return undefined;
    });
    // 两处临时目录写法都得认：os.tmpdir() 自带 8.3 短名，交回里的路径写的是展开后的长名。
    const tempLong = join(realpathSync.native(tmpdir()), 'feng-t2188-long.mjs');
    const tempShort = join(tmpdir(), 'feng-t2188-short.mjs');
    // 别的仓库不能建在系统临时目录里，否则跟要过滤的调试脚本混在一起分不清。
    const scratchDir = mkdtempSync(
      join(dirname(realpathSync.native(tmpdir())), 'feng-other-repo-'),
    );
    cleanups.push(() => rmSync(scratchDir, { recursive: true, force: true }));
    const otherFile = join(scratchDir, 'src', 'outside.ts');
    mkdirSync(join(scratchDir, 'src'), { recursive: true });
    let turns = 0;
    const streamFn: StreamFn = () => {
      turns += 1;
      if (turns === 1) {
        return streamOf(
          message({
            stopReason: 'toolUse',
            content: [
              {
                type: 'toolCall',
                id: 'tc-1',
                name: 'write',
                arguments: { path: 'src/a.ts', content: 'a\n' },
              },
              {
                type: 'toolCall',
                id: 'tc-2',
                name: 'write',
                arguments: { path: tempLong, content: 'debug\n' },
              },
              {
                type: 'toolCall',
                id: 'tc-3',
                name: 'write',
                arguments: { path: tempShort, content: 'debug\n' },
              },
              {
                type: 'toolCall',
                id: 'tc-4',
                name: 'write',
                arguments: { path: otherFile, content: 'outside\n' },
              },
            ] as AssistantMessage['content'],
          }),
        );
      }
      return streamOf(replyOf('状态：做完'));
    };
    const code = await runWithTask(
      { taskId: 't12', cwd },
      {
        streamFn,
        taskBridge: bridge,
        gitRun,
        settings: { ...settings, 工具: { write: true } },
      },
    );

    expect(code).toBe(0);
    const submit = bridge.calls.find((call) => call.payload.action === 'submit');
    // 临时目录里的两条路径一条都不留；仓库外别的绝对路径照旧报，让任务中心去拦。
    expect(submit?.payload.input.changedFiles).toEqual([
      relative(cwd, otherFile).replace(/\\/gu, '/'),
      'src/a.ts',
    ]);
  });

  it('心跳还在飞时又有真动静：只记一笔，回来后补发一条，不一口气塞好几条', async () => {
    const bridge = fakeTaskBridge();
    const rawSend = bridge.sendCommand;
    let inFlight = 0;
    let maxInFlight = 0;
    bridge.sendCommand = async (command: unknown) => {
      const sent = command as TaskCommand;
      if (sent.payload.action !== 'heartbeat') return await rawSend(command);
      bridge.calls.push(sent);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // 任务中心慢：每条心跳 20 毫秒才回。
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight -= 1;
      return taskReply(sent);
    };
    const cwd = tempSessionsDir();
    let turns = 0;
    const streamFn: StreamFn = () => {
      turns += 1;
      if (turns === 1) {
        // 一条回复里五个工具调用：每个跑完都要报一下真动静。
        return streamOf(
          message({
            stopReason: 'toolUse',
            content: [1, 2, 3, 4, 5].map((i) => ({
              type: 'toolCall' as const,
              id: `tc-${String(i)}`,
              name: 'write',
              arguments: { path: `src/f${String(i)}.ts`, content: 'x' },
            })),
          }),
        );
      }
      return streamOf(replyOf('状态：做完'));
    };
    const code = await runWithTask(
      { taskId: 't12', cwd },
      { streamFn, taskBridge: bridge, settings: { ...settings, 工具: { write: true } } },
    );

    expect(code).toBe(0);
    // 同一时刻最多一条心跳在飞。
    expect(maxInFlight).toBe(1);
    const activityBeats = bridge.calls.filter(
      (call) => call.payload.action === 'heartbeat' && call.payload.input['activity'] === true,
    );
    // 不合并时是两次请求开始各一条加五个工具各一条，共 7 条；合并后在飞的那条之外只留一条待补发。
    expect(activityBeats.length).toBeGreaterThanOrEqual(1);
    expect(activityBeats.length).toBeLessThan(7);
  });

  it('共享主仓：交回正文里明写的提交号照交，不拿别人刚提交的 HEAD 顶，也不会被当成没写提交号', async () => {
    const bridge = fakeTaskBridge();
    const gitRun = fakeGit((args) => {
      const key = args.join(' ');
      if (key === 'rev-parse --git-dir') return '.git' + String.fromCharCode(10);
      if (key === 'rev-parse --git-common-dir') return '.git' + String.fromCharCode(10);
      // HEAD 是别的成员刚提交的，不是这件的。
      if (key === 'rev-parse HEAD') return 'other999' + String.fromCharCode(10);
      if (key === 'rev-parse --abbrev-ref HEAD') return 'main' + String.fromCharCode(10);
      return undefined;
    });
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () =>
          streamOf(
            replyOf(
              ['状态：做完', '', '提交号：db2bd35（4 个文件，228 插入 1 删除）'].join(
                String.fromCharCode(10),
              ),
            ),
          ),
        taskBridge: bridge,
        gitRun,
      },
    );

    expect(code).toBe(0);
    const submit = bridge.calls.find((call) => call.payload.action === 'submit');
    expect(submit?.payload.input).toMatchObject({
      taskId: 't12',
      summary: '状态：做完',
      commit: 'db2bd35',
      branch: 'main',
      commitNote: '提交号：db2bd35',
    });
  });

  it('共享主仓里只读件没写过文件，交回空清单也不带提交号', async () => {
    const bridge = fakeTaskBridge();
    const gitRun = fakeGit((args) => {
      const key = args.join(' ');
      if (key === 'rev-parse --git-dir') return '.git\n';
      if (key === 'rev-parse --git-common-dir') return '.git\n';
      if (key === 'rev-parse HEAD') return 'head222\n';
      if (key === 'status --porcelain --untracked-files=all') {
        return ' M plugins/task-board/center.mjs\n';
      }
      return undefined;
    });
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，只读了代码')),
        taskBridge: bridge,
        gitRun,
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit']);
    const submit = taskCalls(bridge.calls)[1];
    expect(submit?.payload.input).toMatchObject({ taskId: 't12', changedFiles: [] });
    expect(submit?.payload.input).not.toHaveProperty('commit');
    expect(submit?.payload.input).not.toHaveProperty('branch');
  });

  it('交回带上任务仓库当前的提交号和分支', async () => {
    const bridge = fakeTaskBridge();
    const cwd = tempSessionsDir();
    const gitRun = fakeGit((args) => {
      const key = args.join(' ');
      // 共享主仓：git 目录和公共目录是同一个，提交号取当前 HEAD，不取混着别人的 diff。
      if (key === 'rev-parse --git-dir') return '.git\n';
      if (key === 'rev-parse --git-common-dir') return '.git\n';
      if (key === 'rev-parse HEAD') return 'abc1234\n';
      if (key === 'rev-parse --abbrev-ref HEAD') return 'feat/交回带提交号\n';
      return undefined;
    });
    let turns = 0;
    const streamFn: StreamFn = () => {
      turns += 1;
      if (turns === 1) {
        return streamOf(
          message({
            stopReason: 'toolUse',
            content: [
              {
                type: 'toolCall',
                id: 'tc-1',
                name: 'write',
                arguments: { path: 'src/a.ts', content: 'a\n' },
              },
            ] as AssistantMessage['content'],
          }),
        );
      }
      return streamOf(replyOf('状态：做完，改了一个文件'));
    };
    const code = await runWithTask(
      { taskId: 't12', cwd },
      {
        streamFn,
        taskBridge: bridge,
        gitRun,
        settings: { ...settings, 工具: { write: true } },
      },
    );

    expect(code).toBe(0);
    expect(taskActionsOf(bridge)).toEqual(['startBySelf', 'submit']);
    const submit = bridge.calls.find((call) => call.payload.action === 'submit');
    expect(submit?.payload.input).toMatchObject({
      taskId: 't12',
      commit: 'abc1234',
      branch: 'feat/交回带提交号',
      changedFiles: ['src/a.ts'],
    });
  });

  it('git 读不到提交号和分支时留空，照常交回', async () => {
    const bridge = fakeTaskBridge();
    const cwd = tempSessionsDir();
    // 没装 git、不是仓库、卡住超时：每条 git 命令都读不到。
    const gitRun = fakeGit();
    let turns = 0;
    const streamFn: StreamFn = () => {
      turns += 1;
      if (turns === 1) {
        return streamOf(
          message({
            stopReason: 'toolUse',
            content: [
              {
                type: 'toolCall',
                id: 'tc-1',
                name: 'write',
                arguments: { path: 'src/a.ts', content: 'a\n' },
              },
            ] as AssistantMessage['content'],
          }),
        );
      }
      return streamOf(replyOf('状态：做完，改了一个文件'));
    };
    const code = await runWithTask(
      { taskId: 't12', cwd },
      {
        streamFn,
        taskBridge: bridge,
        gitRun,
        settings: { ...settings, 工具: { write: true } },
      },
    );

    expect(code).toBe(0);
    expect(taskActionsOf(bridge)).toEqual(['startBySelf', 'submit']);
    const submit = bridge.calls.find((call) => call.payload.action === 'submit');
    expect(submit?.payload.input).toMatchObject({ taskId: 't12', changedFiles: ['src/a.ts'] });
    expect(submit?.payload.input).not.toHaveProperty('commit');
    expect(submit?.payload.input).not.toHaveProperty('branch');
  });

  it('只读件没改文件，交回不带提交号和分支', async () => {
    const bridge = fakeTaskBridge();
    // git 读得到也算不到它头上：这些提交不是这件改的。
    const gitRun = fakeGit((args) => {
      const key = args.join(' ');
      if (key === 'rev-parse --git-dir') return '.git\n';
      if (key === 'rev-parse --git-common-dir') return '.git\n';
      if (key === 'rev-parse HEAD') return 'def5678\n';
      if (key === 'rev-parse --abbrev-ref HEAD') return 'main\n';
      return undefined;
    });
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，只查了代码')),
        taskBridge: bridge,
        gitRun,
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit']);
    const submit = taskCalls(bridge.calls)[1];
    expect(submit?.payload.input).toMatchObject({ taskId: 't12', changedFiles: [] });
    expect(submit?.payload.input).not.toHaveProperty('commit');
    expect(submit?.payload.input).not.toHaveProperty('branch');
  });

  it('交回被退回时改标卡住，带上退回原因和交回摘要', async () => {
    const bridge = fakeTaskBridge();
    const rawSend = bridge.sendCommand;
    const returned = '改了写范围以外的文件';
    bridge.sendCommand = (command: unknown) => {
      const sent = command as TaskCommand;
      if (sent.payload.action === 'submit') {
        bridge.calls.push(sent);
        return Promise.resolve(taskReply(sent, { ok: false, error: returned }));
      }
      return rawSend(command);
    };
    const code = await runWithTask(
      { taskId: 't12' },
      { streamFn: () => streamOf(replyOf('状态：做完，改好了')), taskBridge: bridge },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit', 'stuck']);
    const stuck = taskCalls(bridge.calls)[2];
    expect(stuck?.payload.actor).toEqual({ role: 'dispatcher', memberId: 'feng' });
    const reason = String(stuck?.payload.input.reason);
    expect(reason).toContain(returned);
    expect(reason).toContain('状态：做完，改好了');
  });

  /** 改码件：领活回执带写范围，备副本回执带副本路径。 */
  const codeTask = { readOnly: false, repoPath: 'D:/仓库', writeScope: ['src/a.ts'] };
  const workspaceBridge = (task: Record<string, unknown>, copy: string | undefined) => {
    const bridge = fakeTaskBridge();
    const rawSend = bridge.sendCommand;
    bridge.sendCommand = (command: unknown) => {
      const sent = command as TaskCommand;
      if (sent.payload.action === 'startBySelf') {
        bridge.calls.push(sent);
        return Promise.resolve(taskReply(sent, { ok: true, error: '' }, { task }));
      }
      if (sent.payload.action === 'prepareWorkspace') {
        bridge.calls.push(sent);
        return Promise.resolve(
          taskReply(sent, { ok: true, error: '' }, copy === undefined ? {} : { path: copy }),
        );
      }
      return rawSend(command);
    };
    return bridge;
  };

  it('改码件在副本路径跑，备副本带任务编号', async () => {
    const copy = 'D:/副本/pa/center-t12';
    const bridge = workspaceBridge(codeTask, copy);
    const lines: string[] = [];
    const gitCalls: string[][] = [];
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        taskBridge: bridge,
        env: { FENG_CLI_WORKTREE: '1' },
        log: (line) => lines.push(line),
        gitRun: (args) => {
          gitCalls.push(args);
          return Promise.resolve(args.includes('--abbrev-ref') ? 'pa/center-t12\n' : 'abc1234\n');
        },
      },
    );

    expect(code).toBe(0);
    const actions = actionsOf(bridge.calls);
    expect(actions).toContain('prepareWorkspace');
    const prepare = bridge.calls.find((call) => call.payload.action === 'prepareWorkspace');
    expect(prepare?.payload.actor).toEqual({ role: 'scheduler', memberId: 'feng' });
    expect(prepare?.payload.input).toMatchObject({ taskId: 't12' });
    expect(lines.map(parseLog)).toContainEqual(
      expect.objectContaining({
        type: 'task_board',
        action: 'prepareWorkspace',
        ok: true,
        cwd: copy,
      }),
    );
    expect(gitCalls.every((args) => (args[1] === '-C' ? args[2] === copy : true))).toBe(true);
  });

  it('只读件不建副本，照旧在原目录做', async () => {
    const bridge = workspaceBridge(
      { readOnly: true, repoPath: 'D:/仓库', writeScope: [] },
      undefined,
    );
    const lines: string[] = [];
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        taskBridge: bridge,
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).not.toContain('prepareWorkspace');
    expect(lines.join('\n')).not.toContain('"action":"prepareWorkspace"');
  });

  it('交回带副本里的提交号和分支名', async () => {
    const copy = 'D:/副本/pa/center-t12';
    const bridge = workspaceBridge(codeTask, copy);
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        taskBridge: bridge,
        env: { FENG_CLI_WORKTREE: '1' },
        gitRun: (args) =>
          Promise.resolve(
            args.includes('--git-dir')
              ? '.git/worktrees/center-t12\n'
              : args.includes('--git-common-dir')
                ? 'D:/仓库/.git\n'
                : args.includes('--abbrev-ref')
                  ? 'pa/center-t12\n'
                  : 'abc1234\n',
          ),
      },
    );

    expect(code).toBe(0);
    const submit = bridge.calls.find((call) => call.payload.action === 'submit');
    expect(submit?.payload.input).toMatchObject({ branch: 'pa/center-t12', commit: 'abc1234' });
  });

  it('开工报到的 startBySelf 带上本会话号', async () => {
    const bridge = fakeTaskBridge();
    const lines: string[] = [];
    const code = await runWithTask(
      { taskId: 't12', who: '小风' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        taskBridge: bridge,
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    const sessionEvent = lines.map(parseLog).find((item) => item.type === 'session');
    if (sessionEvent?.type !== 'session') throw new Error('没有 session 事件');
    const start = taskCalls(bridge.calls)[0];
    expect(start?.payload.action).toBe('startBySelf');
    expect(start?.payload.input).toMatchObject({
      taskId: 't12',
      who: '小风',
      sessionId: sessionEvent.id,
    });
  });

  it('开工登记 30 秒没回，用同一请求号重发回 ok 后照常开工', async () => {
    const bridge = fakeTaskBridge();
    const rawSend = bridge.sendCommand;
    let starts = 0;
    bridge.sendCommand = (command: unknown) => {
      const sent = command as TaskCommand;
      if (sent.payload.action === 'startBySelf') {
        bridge.calls.push(sent);
        starts += 1;
        // 第一次管道没回（30 秒超时），第二次照原请求号回执 ok。
        if (starts === 1) return Promise.reject(new Error('风没回这条任务中心命令（等了 30 秒）'));
        return Promise.resolve(taskReply(sent));
      }
      return rawSend(command);
    };
    const code = await runWithTask(
      { taskId: 't12' },
      { streamFn: () => streamOf(replyOf('状态：做完，改好了')), taskBridge: bridge },
    );

    expect(code).toBe(0);
    const retryStarts = bridge.calls.filter((call) => call.payload.action === 'startBySelf');
    expect(retryStarts).toHaveLength(2);
    expect(retryStarts[0]?.payload.requestId).not.toBe('');
    expect(retryStarts[1]?.payload.requestId).toBe(retryStarts[0]?.payload.requestId);
    // 重发回 ok 后照常开工、收尾交回。
    expect(actionsOf(bridge.calls)).toContain('submit');
  });

  it('开工登记重发还没回，退出前放回队里、退出码 1', async () => {
    const bridge = fakeTaskBridge();
    const rawSend = bridge.sendCommand;
    bridge.sendCommand = (command: unknown) => {
      const sent = command as TaskCommand;
      if (sent.payload.action === 'startBySelf') {
        bridge.calls.push(sent);
        return Promise.reject(new Error('风没回这条任务中心命令（等了 30 秒）'));
      }
      return rawSend(command);
    };
    const lines: string[] = [];
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        taskBridge: bridge,
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(1);
    const actions = actionsOf(bridge.calls);
    expect(actions.filter((action) => action === 'startBySelf')).toHaveLength(2);
    expect(actions).toContain('requeue');
    expect(actions).not.toContain('submit');
    expect(
      bridge.calls.find((call) => call.payload.action === 'requeue')?.payload.input,
    ).toMatchObject({ taskId: 't12', reason: '开工登记超时' });
    expect(lines.join('\n')).toContain('开工登记超时');
  });

  it('交回没回话：隔一会儿用同一请求号重发，回 ok 就算交上，不放回队里', async () => {
    const bridge = fakeTaskBridge();
    const rawSend = bridge.sendCommand;
    let submits = 0;
    bridge.sendCommand = (command: unknown) => {
      const sent = command as TaskCommand;
      if (sent.payload.action === 'submit') {
        bridge.calls.push(sent);
        submits += 1;
        // 前两次管道没回（任务中心忙），第三次照原请求号回执 ok。
        if (submits < 3) return Promise.reject(new Error('风没回这条任务中心命令（等了 30 秒）'));
        return Promise.resolve(taskReply(sent));
      }
      return rawSend(command);
    };
    const waits: number[] = [];
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        taskBridge: bridge,
        sleepFn: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      },
    );

    expect(code).toBe(0);
    const submitCalls = bridge.calls.filter((call) => call.payload.action === 'submit');
    expect(submitCalls).toHaveLength(3);
    expect(new Set(submitCalls.map((call) => call.payload.requestId)).size).toBe(1);
    expect(waits.slice(0, 2)).toEqual([5_000, 15_000]);
    expect(actionsOf(bridge.calls)).not.toContain('requeue');
  });

  it('交回一直没交上：收尾标卡住带上交回摘要，不按会话中断放回重做', async () => {
    const bridge = fakeTaskBridge();
    const rawSend = bridge.sendCommand;
    bridge.sendCommand = (command: unknown) => {
      const sent = command as TaskCommand;
      if (sent.payload.action === 'submit') {
        bridge.calls.push(sent);
        return Promise.reject(new Error('风没回这条任务中心命令（等了 30 秒）'));
      }
      return rawSend(command);
    };
    await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        taskBridge: bridge,
        sleepFn: () => Promise.resolve(),
      },
    );

    const actions = actionsOf(bridge.calls);
    expect(actions.filter((action) => action === 'submit')).toHaveLength(4);
    expect(actions).not.toContain('requeue');
    const stuck = bridge.calls.find((call) => call.payload.action === 'stuck');
    expect(String((stuck?.payload.input as { reason?: unknown } | undefined)?.reason)).toContain(
      '做完了但交回没交上',
    );
  });

  it('开工被别人占着（明确拒绝）不开工也不放回', async () => {
    const bridge = fakeTaskBridge({ ok: false, error: '这件已被别人领走' });
    const code = await runWithTask(
      { taskId: 't12' },
      { streamFn: () => streamOf(replyOf('状态：做完，改好了')), taskBridge: bridge },
    );

    expect(code).toBe(1);
    const actions = actionsOf(bridge.calls);
    expect(actions).toEqual(['startBySelf']);
    expect(actions).not.toContain('requeue');
    expect(actions).not.toContain('submit');
  });

  it('submit 回「需求改过了」不判卡住，留给派满风按新版补派', async () => {
    const bridge = fakeTaskBridge();
    const rawSend = bridge.sendCommand;
    const returned = '需求改过了（第 3 版）：照新版本补做再交';
    const lines: string[] = [];
    bridge.sendCommand = (command: unknown) => {
      const sent = command as TaskCommand;
      if (sent.payload.action === 'submit') {
        bridge.calls.push(sent);
        return Promise.resolve(taskReply(sent, { ok: false, error: returned }));
      }
      return rawSend(command);
    };
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        taskBridge: bridge,
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit']);
    expect(lines.join('\n')).toContain('需求改过了，留给派活按新版本补派');
  });

  it('submit 回别的退回原因照旧判卡住', async () => {
    const bridge = fakeTaskBridge();
    const rawSend = bridge.sendCommand;
    const returned = '改了写范围以外的文件';
    bridge.sendCommand = (command: unknown) => {
      const sent = command as TaskCommand;
      if (sent.payload.action === 'submit') {
        bridge.calls.push(sent);
        return Promise.resolve(taskReply(sent, { ok: false, error: returned }));
      }
      return rawSend(command);
    };
    const code = await runWithTask(
      { taskId: 't12' },
      { streamFn: () => streamOf(replyOf('状态：做完，改好了')), taskBridge: bridge },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit', 'stuck']);
    expect(String(taskCalls(bridge.calls)[2]?.payload.input.reason)).toContain(returned);
  });

  it('交回被退回、标卡住也不成时才落 finally 放回队里', async () => {
    const bridge = fakeTaskBridge();
    const rawSend = bridge.sendCommand;
    bridge.sendCommand = (command: unknown) => {
      const sent = command as TaskCommand;
      if (sent.payload.action === 'submit' || sent.payload.action === 'stuck') {
        bridge.calls.push(sent);
        return Promise.resolve(taskReply(sent, { ok: false, error: '改了写范围以外的文件' }));
      }
      return rawSend(command);
    };
    const code = await runWithTask(
      { taskId: 't12' },
      { streamFn: () => streamOf(replyOf('状态：做完，改好了')), taskBridge: bridge },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit', 'stuck', 'requeue']);
    expect(taskCalls(bridge.calls)[3]?.payload.input).toMatchObject({
      taskId: 't12',
      reason: '会话中断',
    });
  });

  it('挂任务中心时首包重发用尽只报警挂起不擅自放回，直到收到上级停会话指令才停', async () => {
    const calls: TaskCommand[] = [];
    const ticker = manualTicker();
    const lines: string[] = [];
    let exhausted = false;
    let stopIssued = false;
    const bridge = {
      calls,
      sendCommand(command: unknown) {
        const sent = command as TaskCommand;
        calls.push(sent);
        if (
          sent.payload.action === 'watchAlert' &&
          sent.payload.input.kind === 'watchdog_retries_exhausted'
        ) {
          exhausted = true;
        }
        const watchCommand =
          sent.payload.action === 'heartbeat' && exhausted && !stopIssued
            ? {
                seq: 1,
                action: 'stop_session',
                guidance: '上游长时间无响应，上级叫停并放回重派',
                requeue: true,
              }
            : undefined;
        if (watchCommand !== undefined) stopIssued = true;
        return Promise.resolve(taskReply(sent, { ok: true, error: '' }, { watchCommand }));
      },
    };
    const running = runWithTask(
      { taskId: 't12' },
      {
        streamFn: (_model, _context, opts) => {
          const stream = createAssistantMessageEventStream();
          opts?.signal?.addEventListener(
            'abort',
            () => {
              stream.push({
                type: 'error',
                reason: 'aborted',
                error: { ...replyOf(''), stopReason: 'aborted', errorMessage: 'aborted' },
              });
            },
            { once: true },
          );
          return stream;
        },
        taskBridge: bridge,
        timeoutMs: 10,
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
        log: (line) => lines.push(line),
      },
    );

    // 等重发用尽并报出 retries_exhausted 预警：此时绝不擅自 requeue。
    for (let i = 0; i < 40 && !exhausted; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(exhausted).toBe(true);
    expect(actionsOf(calls)).not.toContain('requeue');

    // 上级经下一次心跳下发 stop_session 指令后，才优雅停下放回。
    ticker.tick();
    const code = await running;
    expect(code).toBe(1);
    expect(actionsOf(calls)).toContain('requeue');
  });

  it('请求超上限是程序自己判出来的中断，照旧放回队里', async () => {
    const bridge = fakeTaskBridge();
    let calls = 0;
    // 每次都调工具、不停手，请求用到上限被强行结束；最后一句写成没做完也不标卡住。
    const streamFn: StreamFn = () => {
      calls += 1;
      return streamOf(
        message({
          stopReason: 'toolUse',
          content: [
            { type: 'toolCall', id: `tc-${calls}`, name: 'progress-tool', arguments: { n: calls } },
          ] as AssistantMessage['content'],
        }),
      );
    };
    const code = await runCli(
      { task: '改一行', taskId: 't12' },
      {
        settings: { ...settings, 请求上限: { 收尾提醒: 1, 停下: 2 } },
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: () => undefined,
        taskBridge: bridge,
      },
    );

    expect(code).toBe(1);
    expect(taskActionsOf(bridge)).toEqual(['startBySelf', 'requeue']);
    expect(
      bridge.calls.find((call) => call.payload.action === 'requeue')?.payload.input,
    ).toMatchObject({ taskId: 't12' });
  });

  it('跑到一半被掐放回队里，原因「会话中断」', async () => {
    const bridge = fakeTaskBridge();
    // 空回复会进重试分支；让它记这一行时抛出去，模拟这一轮被意外打断、走不到收尾。
    const streamFn: StreamFn = () => streamOf(message({ content: [] }));
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn,
        taskBridge: bridge,
        log: (line) => {
          if (line.includes('"type":"retry"')) throw new Error('这一轮被打断了');
        },
      },
    );

    expect(code).toBe(1);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'requeue']);
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      reason: '会话中断',
    });
  });

  it('不带 --task-id 不发任何命令', async () => {
    const bridge = fakeTaskBridge();
    const code = await runWithTask({}, { streamFn: () => streamOf(message()), taskBridge: bridge });

    expect(code).toBe(0);
    expect(bridge.calls).toEqual([]);
  });

  it('被别人占着时打印原因，退出码非 0，不开工', async () => {
    const bridge = fakeTaskBridge({ ok: false, error: '这件是「进行中」（别人），不能接' });
    const streamFn = vi.fn<StreamFn>(() => streamOf(message()));
    const lines: string[] = [];
    const code = await runWithTask(
      { taskId: 't12' },
      { streamFn, taskBridge: bridge, log: (line) => lines.push(line) },
    );

    expect(code).toBe(1);
    expect(streamFn).not.toHaveBeenCalled();
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf']);
    expect(lines.join('\n')).toContain('不能接');
  });

  it('没设 FENG_DATA_DIR 只打一行提示，照常干活', async () => {
    const lines: string[] = [];
    const streamFn = vi.fn<StreamFn>(() => streamOf(message()));
    const pipe = fakeTaskPipe({ linked: false });
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn,
        env: {},
        connectTaskPipe: pipe.connectTaskPipe,
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    expect(streamFn).toHaveBeenCalled();
    expect(lines.join('\n')).toContain('FENG_DATA_DIR');
  });

  it('风开着连得上管道就走管道，不直写任务库', async () => {
    const pipe = fakeTaskPipe({ linked: true });
    const direct = fakeTaskBridge();
    let directOpened = false;
    const code = await runWithTask(
      { taskId: 't12', who: '小风' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        env: { FENG_DATA_DIR: 'D:/假数据' },
        connectTaskPipe: pipe.connectTaskPipe,
        ensureBase: () => Promise.resolve(null),
        openDirectTaskBridge: () => {
          directOpened = true;
          return Promise.resolve(direct);
        },
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(pipe.sent)).toEqual(['startBySelf', 'submit']);
    expect(taskCalls(pipe.sent)[0]?.pluginId).toBe('task-board');
    expect(taskCalls(pipe.sent)[0]?.event).toBe('task-board/command');
    expect(taskCalls(pipe.sent)[0]?.payload.input).toMatchObject({ taskId: 't12', who: '小风' });
    // 风开着就不碰任务库，也不留一根没关的管道。
    expect(directOpened).toBe(false);
    expect(direct.calls).toEqual([]);
    expect(pipe.closedCount()).toBe(1);
  });

  it('风没开连不上管道才直写任务库', async () => {
    const pipe = fakeTaskPipe({ linked: false });
    const direct = fakeTaskBridge();
    const dirs: string[] = [];
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：没做完：卡在缺权限')),
        env: { FENG_DATA_DIR: 'D:/假数据' },
        connectTaskPipe: pipe.connectTaskPipe,
        ensureBase: () => Promise.resolve(null),
        openDirectTaskBridge: (dataDir) => {
          dirs.push(dataDir);
          return Promise.resolve(direct);
        },
      },
    );

    expect(code).toBe(0);
    expect(pipe.sent).toEqual([]);
    expect(dirs).toEqual(['D:/假数据']);
    expect(actionsOf(direct.calls)).toEqual(['startBySelf', 'stuck']);
    expect(taskCalls(direct.calls)[1]?.payload.input).toMatchObject({ reason: '卡在缺权限' });
  });

  it('连任务中心管道时带上基座地址文件里的令牌', async () => {
    const pipe = fakeTaskPipe({ linked: true });
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        env: { FENG_DATA_DIR: 'D:/假数据' },
        connectTaskPipe: pipe.connectTaskPipe,
        ensureBase: () => Promise.resolve({ address: { token: 'from-address-file' } }),
      },
    );

    expect(code).toBe(0);
    expect(pipe.tokens).toEqual(['from-address-file']);
  });

  it('FENG_NO_AUTOSTART 下 ensureBase 不给令牌，从地址文件读到令牌仍能连上管道', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-pipe-token-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, '运行'));
    writeFileSync(
      join(dir, '运行', '基座地址.json'),
      JSON.stringify({ pid: 999999, pipe: 'ignored', token: 'secret-from-file' }),
      'utf8',
    );
    const pipe = fakeTaskPipe({ linked: true, acceptToken: 'secret-from-file' });
    const direct = fakeTaskBridge();
    let directOpened = false;
    const code = await runWithTask(
      { taskId: 't12', who: '小风' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        env: { FENG_DATA_DIR: dir, FENG_NO_AUTOSTART: '1' },
        connectTaskPipe: pipe.connectTaskPipe,
        ensureBase: () => Promise.resolve(null),
        openDirectTaskBridge: () => {
          directOpened = true;
          return Promise.resolve(direct);
        },
      },
    );

    expect(code).toBe(0);
    // ensureBase 空手回来也不影响：令牌从地址文件里读出来，第一下就带上连上了。
    expect(pipe.tokens).toEqual(['secret-from-file']);
    expect(actionsOf(pipe.sent)).toEqual(['startBySelf', 'submit']);
    // 管道走通就不碰任务库，也不留没关的管道。
    expect(directOpened).toBe(false);
    expect(direct.calls).toEqual([]);
    expect(pipe.closedCount()).toBe(1);
  });

  it('地址文件没有令牌时，不带令牌也照样试连一次（老版窗口管道）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-pipe-no-token-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const pipe = fakeTaskPipe({ linked: true, acceptToken: '' });
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        env: { FENG_DATA_DIR: dir, FENG_NO_AUTOSTART: '1' },
        connectTaskPipe: pipe.connectTaskPipe,
        ensureBase: () => Promise.resolve(null),
      },
    );

    expect(code).toBe(0);
    expect(pipe.tokens).toEqual(['']);
    expect(actionsOf(pipe.sent)).toEqual(['startBySelf', 'submit']);
  });

  it('带令牌和不带令牌都连不上才退回直写任务库', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-pipe-fail-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, '运行'));
    writeFileSync(
      join(dir, '运行', '基座地址.json'),
      JSON.stringify({ pid: 999999, pipe: 'ignored', token: 'bad-token' }),
      'utf8',
    );
    const pipe = fakeTaskPipe({ linked: false });
    const direct = fakeTaskBridge();
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：没做完：卡在缺权限')),
        env: { FENG_DATA_DIR: dir, FENG_NO_AUTOSTART: '1' },
        connectTaskPipe: pipe.connectTaskPipe,
        ensureBase: () => Promise.resolve(null),
        openDirectTaskBridge: () => Promise.resolve(direct),
      },
    );

    expect(code).toBe(0);
    // 先带地址文件里的令牌试，再不带令牌试一次，两次都不通才直写。
    expect(pipe.tokens).toEqual(['bad-token', '']);
    expect(pipe.sent).toEqual([]);
    expect(actionsOf(direct.calls)).toEqual(['startBySelf', 'stuck']);
    expect(taskCalls(direct.calls)[1]?.payload.input).toMatchObject({ reason: '卡在缺权限' });
  });

  it('拉基座超时连不上管道就退回直写任务库', async () => {
    const pipe = fakeTaskPipe({ linked: false });
    const direct = fakeTaskBridge();
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：没做完：拉基座超时')),
        env: { FENG_DATA_DIR: 'D:/假数据' },
        connectTaskPipe: pipe.connectTaskPipe,
        ensureBase: () => Promise.resolve(null),
        openDirectTaskBridge: () => Promise.resolve(direct),
      },
    );

    expect(code).toBe(0);
    expect(pipe.sent).toEqual([]);
    expect(actionsOf(direct.calls)).toEqual(['startBySelf', 'stuck']);
    expect(taskCalls(direct.calls)[1]?.payload.input).toMatchObject({ reason: '拉基座超时' });
  });

  it('风应用不认开工这个动作时只停这一个，桥留着，会话照常干活不退', async () => {
    const pipe = fakeTaskPipe({
      linked: true,
      reject: () => new Error('不是允许的任务中心命令'),
    });
    const lines: string[] = [];
    const streamFn = vi.fn<StreamFn>(() => streamOf(replyOf('状态：做完，改好了')));
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn,
        env: { FENG_DATA_DIR: 'D:/假数据' },
        connectTaskPipe: pipe.connectTaskPipe,
        ensureBase: () => Promise.resolve(null),
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    expect(streamFn).toHaveBeenCalled();
    // 开工这条被拒只记一行，不把桥丢掉；这一轮没挂上任务中心，后面也不再往风里发。
    expect(lines.join('\n')).toContain('"action":"startBySelf"');
    expect(lines.join('\n')).toContain('风应用不认这个动作');
    expect(actionsOf(pipe.sent)).toEqual(['startBySelf']);
    expect(pipe.closedCount()).toBe(1);
  });

  it('心跳被拒只停心跳：交回照样发出，还记一行「风应用不认这个动作」', async () => {
    const ticker = manualTicker();
    const calls: TaskCommand[] = [];
    const bridge = {
      sendCommand: (command: unknown) => {
        const sent = command as TaskCommand;
        calls.push(sent);
        return sent.payload.action === 'heartbeat'
          ? Promise.reject(new Error('不是允许的任务中心命令'))
          : Promise.resolve(taskReply(sent));
      },
    };
    const lines: string[] = [];
    const gated = gatedStream();
    const running = runCli(
      { task: '改一行', taskId: 't12' },
      {
        settings,
        streamFn: gated.streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
        taskBridge: bridge,
        gitRun: fakeGit(),
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );
    await waitFor(() => calls.some((call) => call.payload.action === 'startBySelf'));
    ticker.tick();
    await waitFor(() => lines.some((line) => line.includes('"action":"heartbeat"')));
    // 心跳停用后计时器也停了：再 tick 不再发。
    ticker.tick();
    gated.release(replyOf('状态：做完，改好了'));
    expect(await running).toBe(0);
    expect(calls.map((call) => call.payload.action)).toEqual([
      'startBySelf',
      'heartbeat',
      'submit',
    ]);
    expect(
      lines.some(
        (line) => line.includes('"action":"heartbeat"') && line.includes('风应用不认这个动作'),
      ),
    ).toBe(true);
    expect(
      lines.some((line) => line.includes('"action":"submit"') && line.includes('"ok":true')),
    ).toBe(true);
  });

  /**
   * 心跳按给定原因被拒：起一轮挂着任务中心的会话，先走过来一条心跳（请求一发出那条动静就是它），再 tick 一次看心跳停没停。
   * 交回、卡住、放回这些别的动作照常回成功。
   */
  const runWithRefusedHeartbeat = async (
    error: string,
  ): Promise<{
    calls: TaskCommand[];
    lines: string[];
    gated: ReturnType<typeof gatedStream>;
    running: Promise<number>;
  }> => {
    const ticker = manualTicker();
    const calls: TaskCommand[] = [];
    const bridge = {
      sendCommand: (command: unknown) => {
        const sent = command as TaskCommand;
        calls.push(sent);
        return Promise.resolve(
          sent.payload.action === 'heartbeat'
            ? taskReply(sent, { ok: false, error })
            : taskReply(sent),
        );
      },
    };
    const lines: string[] = [];
    const gated = gatedStream();
    const running = runCli(
      { task: '改一行', taskId: 't12' },
      {
        settings,
        streamFn: gated.streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
        taskBridge: bridge,
        gitRun: fakeGit(),
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );
    await waitFor(() => calls.some((call) => call.payload.action === 'startBySelf'));
    ticker.tick();
    await waitFor(() =>
      lines.some((line) => line.includes('"action":"heartbeat"') && line.includes('"ok":false')),
    );
    // 等拒完这一条（停心跳或停会话）再 tick：计时器停了就不该再发。
    await new Promise((resolve) => setTimeout(resolve, 10));
    ticker.tick();
    return { calls, lines, gated, running };
  };

  it('心跳被拒「这件现在是「已完成」，不在做」：会话当场停下，不发交回也不放回', async () => {
    const { calls, lines, gated, running } =
      await runWithRefusedHeartbeat('这件现在是「已完成」，不在做');
    gated.release(replyOf('状态：做完，改好了'));
    expect(await running).toBe(0);
    // 心跳之后只该有收尾那一条日志：没有 submit、stuck、requeue。
    expect(calls.map((call) => call.payload.action)).toEqual(['startBySelf', 'heartbeat']);
    expect(
      lines.some(
        (line) =>
          line.includes('"type":"stopped"') &&
          line.includes('这件已不归本会话：这件现在是「已完成」，不在做'),
      ),
    ).toBe(true);
  });

  it('心跳被拒「找不到任务」：同样当场停下，不发交回也不放回', async () => {
    const { calls, lines, gated, running } = await runWithRefusedHeartbeat('找不到任务 t12');
    gated.release(replyOf('状态：做完，改好了'));
    expect(await running).toBe(0);
    expect(calls.map((call) => call.payload.action)).toEqual(['startBySelf', 'heartbeat']);
    expect(
      lines.some(
        (line) =>
          line.includes('"type":"stopped"') && line.includes('这件已不归本会话：找不到任务 t12'),
      ),
    ).toBe(true);
  });

  it('心跳被拒别的原因：只停心跳，会话照跑、照常交回', async () => {
    const { calls, lines, gated, running } =
      await runWithRefusedHeartbeat('这件是别的会话在做，不是你这个会话');
    gated.release(replyOf('状态：做完，改好了'));
    expect(await running).toBe(0);
    expect(calls.map((call) => call.payload.action)).toEqual([
      'startBySelf',
      'heartbeat',
      'submit',
    ]);
    expect(lines.some((line) => line.includes('"type":"stopped"'))).toBe(false);
  });

  it('交回被拒时改标卡住，卡住发得出去就不再放回', async () => {
    const pipe = fakeTaskPipe({
      linked: true,
      reject: (command) =>
        command.payload.action === 'submit' ? new Error('不是允许的任务中心命令') : undefined,
    });
    const lines: string[] = [];
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        env: { FENG_DATA_DIR: 'D:/假数据' },
        connectTaskPipe: pipe.connectTaskPipe,
        ensureBase: () => Promise.resolve(null),
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(pipe.sent)).toEqual(['startBySelf', 'submit', 'stuck']);
    expect(String(taskCalls(pipe.sent)[2]?.payload.input['reason'])).toContain('交回被退回');
    expect(lines.join('\n')).toContain('"error":"风应用不认这个动作"');
  });

  it('交回、卡住、放回全被拒时日志留一行，退出不抛错', async () => {
    const refused = new Set(['submit', 'stuck', 'requeue']);
    const pipe = fakeTaskPipe({
      linked: true,
      reject: (command) =>
        refused.has(command.payload.action) ? new Error('不是允许的任务中心命令') : undefined,
    });
    const lines: string[] = [];
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        env: { FENG_DATA_DIR: 'D:/假数据' },
        connectTaskPipe: pipe.connectTaskPipe,
        ensureBase: () => Promise.resolve(null),
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(pipe.sent)).toEqual(['startBySelf', 'submit', 'stuck', 'requeue']);
    expect(lines.join('\n')).toContain('任务中心不收交回，交回只在会话记录里');
  });

  it('交回、卡住、放回全被拒时会话记录最后一行是能解析的 task_board JSON', async () => {
    const refused = new Set(['submit', 'stuck', 'requeue']);
    const pipe = fakeTaskPipe({
      linked: true,
      reject: (command) =>
        refused.has(command.payload.action) ? new Error('不是允许的任务中心命令') : undefined,
    });
    const lines: string[] = [];
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        env: { FENG_DATA_DIR: 'D:/假数据' },
        connectTaskPipe: pipe.connectTaskPipe,
        ensureBase: () => Promise.resolve(null),
        log: (line) => lines.push(line),
      },
    );

    expect(code).toBe(0);
    const last = parseLog(lines.at(-1) ?? '{}');
    expect(last.type).toBe('task_board');
    if (last.type === 'task_board') {
      expect(last.action).toBe('settle');
      expect(last.ok).toBe(false);
      expect(last.error).toBe('任务中心不收交回，交回只在会话记录里');
    }
  });

  it('收到 SIGTERM 时把还在做上的任务放回队里，退出码 143', async () => {
    const bridge = fakeTaskBridge();
    const signals = fakeSignalSource();
    const exitCodes: number[] = [];
    const gated = gatedStream();
    const running = runWithTask(
      { taskId: 't12', who: '小风' },
      {
        streamFn: gated.streamFn,
        taskBridge: bridge,
        signalSource: signals.source,
        exit: (code) => exitCodes.push(code),
      },
    );
    // 等这一轮真的标成在做，再发信号。
    await waitFor(() => taskCalls(bridge.calls).length === 1);
    signals.emit('SIGTERM');
    await waitFor(() => exitCodes.length === 1);

    expect(exitCodes).toEqual([143]);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'requeue']);
    expect(taskCalls(bridge.calls)[1]?.payload.actor).toEqual({
      role: 'dispatcher',
      memberId: '小风',
    });
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      reason: '命令行被关掉，放回队里',
    });

    // 放走这一轮：收尾和 finally 都不再补一条，监听也摘掉了。
    gated.release(replyOf('状态：没做完'));
    await running;
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'requeue']);
    expect(signals.listenerCount('SIGTERM')).toBe(0);
  });

  it('收到 SIGHUP（终端窗口被关）时把还在做上的任务放回队里，退出码 129', async () => {
    const bridge = fakeTaskBridge();
    const signals = fakeSignalSource();
    const exitCodes: number[] = [];
    const gated = gatedStream();
    const running = runWithTask(
      { taskId: 't12', who: '小风' },
      {
        streamFn: gated.streamFn,
        taskBridge: bridge,
        signalSource: signals.source,
        exit: (code) => exitCodes.push(code),
      },
    );
    await waitFor(() => taskCalls(bridge.calls).length === 1);
    signals.emit('SIGHUP');
    await waitFor(() => exitCodes.length === 1);

    expect(exitCodes).toEqual([129]);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'requeue']);
    expect(taskCalls(bridge.calls)[1]?.payload.actor).toEqual({
      role: 'dispatcher',
      memberId: '小风',
    });
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      reason: '终端窗口被关',
    });

    gated.release(replyOf('状态：没做完'));
    await running;
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'requeue']);
    expect(signals.listenerCount('SIGHUP')).toBe(0);
  });

  it('收到 SIGBREAK（Ctrl+Break）时把还在做上的任务放回队里，退出码 149', async () => {
    const bridge = fakeTaskBridge();
    const signals = fakeSignalSource();
    const exitCodes: number[] = [];
    const gated = gatedStream();
    const running = runWithTask(
      { taskId: 't12', who: '小风' },
      {
        streamFn: gated.streamFn,
        taskBridge: bridge,
        signalSource: signals.source,
        exit: (code) => exitCodes.push(code),
      },
    );
    await waitFor(() => taskCalls(bridge.calls).length === 1);
    signals.emit('SIGBREAK');
    await waitFor(() => exitCodes.length === 1);

    expect(exitCodes).toEqual([149]);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'requeue']);
    expect(taskCalls(bridge.calls)[1]?.payload.actor).toEqual({
      role: 'dispatcher',
      memberId: '小风',
    });
    expect(taskCalls(bridge.calls)[1]?.payload.input).toMatchObject({
      taskId: 't12',
      reason: '被 Ctrl+Break 中断',
    });

    gated.release(replyOf('状态：没做完'));
    await running;
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'requeue']);
    expect(signals.listenerCount('SIGBREAK')).toBe(0);
  });

  it('已经交回（待验收）后再收到信号，不再放回队里', async () => {
    const bridge = fakeTaskBridge();
    const signals = fakeSignalSource();
    const exitCodes: number[] = [];
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        taskBridge: bridge,
        signalSource: signals.source,
        exit: (code) => exitCodes.push(code),
        log: (line) => {
          // 交回这条命令发出去之后再发信号：这时不该再放回队里。
          if (line.includes('"action":"submit"')) signals.emit('SIGTERM');
        },
      },
    );

    expect(code).toBe(0);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'submit']);
    expect(exitCodes).toEqual([143]);
  });

  it('桥卡住时最多等一会儿就照样退，退出码 130', async () => {
    const calls: TaskCommand[] = [];
    const stuck = {
      calls,
      sendCommand(command: unknown): Promise<unknown> {
        const sent = command as TaskCommand;
        calls.push(sent);
        // 放回队里这条卡住不回：进程不能跟着一起卡死。
        if (sent.payload.action === 'requeue') return new Promise<unknown>(() => undefined);
        return Promise.resolve(taskReply(sent));
      },
    };
    const signals = fakeSignalSource();
    const exitCodes: number[] = [];
    const gated = gatedStream();
    const running = runWithTask(
      { taskId: 't12' },
      {
        streamFn: gated.streamFn,
        taskBridge: stuck,
        signalSource: signals.source,
        exit: (code) => exitCodes.push(code),
        shutdownTimeoutMs: 20,
      },
    );
    await waitFor(() => taskCalls(calls).length === 1);
    const sentAt = Date.now();
    signals.emit('SIGINT');
    await waitFor(() => exitCodes.length === 1);

    expect(Date.now() - sentAt).toBeGreaterThanOrEqual(15);
    expect(exitCodes).toEqual([130]);
    expect(actionsOf(calls)).toEqual(['startBySelf', 'requeue']);

    // 卡住的那条不再补发。
    gated.release(replyOf('状态：没做完'));
    await running;
    expect(actionsOf(calls)).toEqual(['startBySelf', 'requeue']);
  });

  it('收到关停信号时先结束后台子进程树再退出，主流程收尾再兜底收一次', async () => {
    const bridge = fakeTaskBridge();
    const signals = fakeSignalSource();
    const order: string[] = [];
    const gated = gatedStream();
    const running = runWithTask(
      { taskId: 't12' },
      {
        streamFn: gated.streamFn,
        taskBridge: bridge,
        signalSource: signals.source,
        exit: (code) => order.push(`exit:${code}`),
        killDetachedChildren: () => order.push('kill'),
      },
    );
    await waitFor(() => taskCalls(bridge.calls).length === 1);
    signals.emit('SIGINT');
    await waitFor(() => order.some((item) => item.startsWith('exit:')));

    // 关停路径：退出之前已经收过后台子进程。
    expect(order).toEqual(['kill', 'exit:130']);

    gated.release(replyOf('状态：没做完'));
    await running;
    // 主流程 finally 也走一次：两条退出路径都收。
    expect(order).toEqual(['kill', 'exit:130', 'kill']);
  });

  it('没收到信号、正常跑完时，主流程收尾结束后台子进程树一次', async () => {
    let kills = 0;
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        taskBridge: fakeTaskBridge(),
        signalSource: fakeSignalSource().source,
        exit: () => undefined,
        killDetachedChildren: () => {
          kills += 1;
        },
      },
    );

    expect(code).toBe(0);
    expect(kills).toBe(1);
  });

  it('结束后台子进程出错时只记一行，不挡关停和收尾', async () => {
    const bridge = fakeTaskBridge();
    const signals = fakeSignalSource();
    const exitCodes: number[] = [];
    const lines: string[] = [];
    const gated = gatedStream();
    const running = runWithTask(
      { taskId: 't12' },
      {
        streamFn: gated.streamFn,
        taskBridge: bridge,
        signalSource: signals.source,
        exit: (code) => exitCodes.push(code),
        log: (line) => lines.push(line),
        killDetachedChildren: () => {
          throw new Error('taskkill 起不来');
        },
      },
    );
    await waitFor(() => taskCalls(bridge.calls).length === 1);
    signals.emit('SIGTERM');
    await waitFor(() => exitCodes.length === 1);

    expect(exitCodes).toEqual([143]);
    expect(actionsOf(bridge.calls)).toEqual(['startBySelf', 'requeue']);
    gated.release(replyOf('状态：没做完'));
    await running;
    const cleanupLines = lines.filter((line) => line.includes('"kill_detached_children"'));
    expect(cleanupLines).toHaveLength(2);
    expect(cleanupLines[0]).toContain('taskkill 起不来');
  });

  /** 手动心跳计时器：tick 一下就是过了 30 秒。 */
  const manualTicker = () => {
    let tick: () => void = () => undefined;
    let clears = 0;
    let intervalMs = 0;
    const setIntervalFn = ((fn: () => void, ms: number) => {
      intervalMs = ms;
      tick = fn;
      return { unref: () => undefined } as unknown as ReturnType<typeof setInterval>;
    }) as typeof globalThis.setInterval;
    const clearIntervalFn = (() => {
      clears += 1;
      tick = () => undefined;
    }) as typeof globalThis.clearInterval;
    return {
      setIntervalFn,
      clearIntervalFn,
      tick: () => tick(),
      clears: () => clears,
      intervalMs: () => intervalMs,
    };
  };

  it('每 30 秒报一次平安，带 pid、doing、doingSince', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const bridge = fakeTaskBridge();
    const gated = gatedStream();
    const running = runWithTask(
      { taskId: 't12' },
      { streamFn: gated.streamFn, taskBridge: bridge },
    );
    // 等 startBySelf 发出、心跳计时器挂上。
    for (let i = 0; i < 20 && bridge.calls.length === 0; i += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.calls.length).toBeGreaterThan(0);
    vi.advanceTimersByTime(30_000);
    await vi.advanceTimersByTimeAsync(0);
    const beats = taskCalls(bridge.calls).filter((call) => call.payload.action === 'heartbeat');
    expect(beats).toHaveLength(1);
    expect(beats[0]?.payload.input).toMatchObject({
      pid: process.pid,
      doing: '等模型回话',
      doingSince: Date.parse('2026-01-01T00:00:00.000Z'),
    });
    expect(beats[0]?.payload.input).not.toHaveProperty('doingTimeoutMs');
    vi.advanceTimersByTime(30_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(
      taskCalls(bridge.calls).filter((call) => call.payload.action === 'heartbeat'),
    ).toHaveLength(2);
    gated.release(replyOf('状态：做完'));
    vi.useRealTimers();
    await running;
  });

  it('工具开始和结束时 doing 跟着变，自带超时也带上', async () => {
    const bridge = fakeTaskBridge();
    const ticker = manualTicker();
    let releaseRun: (result: PtcRunResult) => void = () => undefined;
    const runGate = new Promise<PtcRunResult>((resolve) => {
      releaseRun = resolve;
    });
    const ptcRuntime: PtcRuntime = { run: () => runGate };
    let turns = 0;
    let releaseSecond: ((final: AssistantMessage) => void) | undefined;
    const secondGate = new Promise<AssistantMessage>((resolve) => {
      releaseSecond = resolve;
    });
    const streamFn: StreamFn = () => {
      turns += 1;
      if (turns === 1) {
        return streamOf(
          message({
            stopReason: 'toolUse',
            content: [
              {
                type: 'toolCall',
                id: 'tc-1',
                name: RUN_CODE_TOOL_NAME,
                arguments: { code: 'inspect(1)', description: '算一下' },
              },
            ] as AssistantMessage['content'],
          }),
        );
      }
      const stream = createAssistantMessageEventStream();
      void secondGate.then((final) => {
        stream.push({ type: 'start', partial: message({ content: [], stopReason: 'stop' }) });
        stream.push({ type: 'done', reason: 'stop', message: final });
      });
      return stream;
    };
    const lines: string[] = [];
    const running = runCli(
      { task: '算一下', taskId: 't12', mode: 'ptc' },
      {
        settings,
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
        taskBridge: bridge,
        ptcRuntime,
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );
    await waitFor(() => lines.some((line) => line.includes('"type":"tool_execution_start"')));
    expect(ticker.intervalMs()).toBe(30_000);
    ticker.tick();
    await waitFor(() =>
      taskCalls(bridge.calls).some((call) => call.payload.action === 'heartbeat'),
    );
    const during = taskCalls(bridge.calls).find((call) => call.payload.action === 'heartbeat');
    expect(String(during?.payload.input.doing)).toContain(RUN_CODE_TOOL_NAME);
    expect(during?.payload.input.doingTimeoutMs).toBe(DEFAULT_TOTAL_TIMEOUT_MS);
    expect(during?.payload.input.doingSince).toBeGreaterThan(0);

    releaseRun({ ok: true });
    await waitFor(() => turns >= 2);
    // 工具一跑完立刻报一条：doing 报空（长命令的窗口当场收掉），并刷一次真动静。
    await waitFor(
      () =>
        taskCalls(bridge.calls).filter((call) => call.payload.action === 'heartbeat').length >= 2,
    );
    const afterTool = taskCalls(bridge.calls).filter(
      (call) => call.payload.action === 'heartbeat',
    )[1];
    expect(afterTool?.payload.input.doing).toBe('');
    expect(afterTool?.payload.input).toMatchObject({ activity: true });
    expect(afterTool?.payload.input).not.toHaveProperty('doingTimeoutMs');
    ticker.tick();
    await waitFor(
      () =>
        taskCalls(bridge.calls).filter((call) => call.payload.action === 'heartbeat').length >= 3,
    );
    const after = taskCalls(bridge.calls).filter((call) => call.payload.action === 'heartbeat')[2];
    expect(after?.payload.input.doing).toBe('等模型回话');
    expect(after?.payload.input).not.toHaveProperty('doingTimeoutMs');
    expect(after?.payload.input).not.toHaveProperty('activity');
    releaseSecond?.(replyOf('状态：做完'));
    await running;
  });

  it('run_code 里写了更长的子调用时限时按它报，不按默认 10 分钟', async () => {
    const bridge = fakeTaskBridge();
    const ticker = manualTicker();
    let releaseRun: (result: PtcRunResult) => void = () => undefined;
    const runGate = new Promise<PtcRunResult>((resolve) => {
      releaseRun = resolve;
    });
    const ptcRuntime: PtcRuntime = { run: () => runGate };
    let turns = 0;
    const streamFn: StreamFn = () => {
      turns += 1;
      if (turns === 1) {
        return streamOf(
          message({
            stopReason: 'toolUse',
            content: [
              {
                type: 'toolCall',
                id: 'tc-1',
                name: RUN_CODE_TOOL_NAME,
                arguments: {
                  code: 'await bash({ command: "node 深度研究.mjs", timeout: 1700 })',
                  description: '等深度研究',
                },
              },
            ] as AssistantMessage['content'],
          }),
        );
      }
      return streamOf(replyOf('状态：做完'));
    };
    const lines: string[] = [];
    const running = runCli(
      { task: '等研究', taskId: 't12', mode: 'ptc' },
      {
        settings,
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
        taskBridge: bridge,
        ptcRuntime,
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );
    await waitFor(() => lines.some((line) => line.includes('"type":"tool_execution_start"')));
    ticker.tick();
    await waitFor(() =>
      taskCalls(bridge.calls).some((call) => call.payload.action === 'heartbeat'),
    );
    const during = taskCalls(bridge.calls).find((call) => call.payload.action === 'heartbeat');
    // 程序里声明的 1700 秒比整段程序的默认 10 分钟长：按长的报，命令还在正常跑就别被判失联。
    expect(during?.payload.input.doingTimeoutMs).toBe(1700 * 1000);
    releaseRun({ ok: true });
    await running;
  });

  it('run_code 里连着好几个子调用时按各子调用时限之和报整段预算', async () => {
    const bridge = fakeTaskBridge();
    const ticker = manualTicker();
    let releaseRun: (result: PtcRunResult) => void = () => undefined;
    const runGate = new Promise<PtcRunResult>((resolve) => {
      releaseRun = resolve;
    });
    const ptcRuntime: PtcRuntime = { run: () => runGate };
    let turns = 0;
    const streamFn: StreamFn = () => {
      turns += 1;
      if (turns === 1) {
        return streamOf(
          message({
            stopReason: 'toolUse',
            content: [
              {
                type: 'toolCall',
                id: 'tc-1',
                name: RUN_CODE_TOOL_NAME,
                arguments: {
                  code:
                    'await bash({ command: "npm test", timeout: 700 });\n' +
                    'await bash({ command: "npm run build", timeoutMs: 300000 });',
                  description: '跑测试和构建',
                },
              },
            ] as AssistantMessage['content'],
          }),
        );
      }
      return streamOf(replyOf('状态：做完'));
    };
    const lines: string[] = [];
    const running = runCli(
      { task: '跑测试和构建', taskId: 't12', mode: 'ptc' },
      {
        settings,
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
        taskBridge: bridge,
        ptcRuntime,
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );
    await waitFor(() => lines.some((line) => line.includes('"type":"tool_execution_start"')));
    ticker.tick();
    await waitFor(() =>
      taskCalls(bridge.calls).some((call) => call.payload.action === 'heartbeat'),
    );
    const during = taskCalls(bridge.calls).find((call) => call.payload.action === 'heartbeat');
    // 整段程序要连着跑两个子调用：700 秒加 5 分钟，各算各的，加起来报，不按最长的那个报。
    expect(during?.payload.input.doingTimeoutMs).toBe(700 * 1000 + 300_000);
    releaseRun({ ok: true });
    await running;
  });

  it('run_code 整段预算最多到 30 分钟，和任务中心认的上限一致', async () => {
    const bridge = fakeTaskBridge();
    const ticker = manualTicker();
    let releaseRun: (result: PtcRunResult) => void = () => undefined;
    const runGate = new Promise<PtcRunResult>((resolve) => {
      releaseRun = resolve;
    });
    const ptcRuntime: PtcRuntime = { run: () => runGate };
    let turns = 0;
    const streamFn: StreamFn = () => {
      turns += 1;
      if (turns === 1) {
        return streamOf(
          message({
            stopReason: 'toolUse',
            content: [
              {
                type: 'toolCall',
                id: 'tc-1',
                name: RUN_CODE_TOOL_NAME,
                arguments: {
                  code:
                    'await bash({ command: "a", timeout: 1500 });\n' +
                    'await bash({ command: "b", timeout: 1500 });\n' +
                    'await bash({ command: "c", timeout: 1500 });',
                  description: '三条长命令',
                },
              },
            ] as AssistantMessage['content'],
          }),
        );
      }
      return streamOf(replyOf('状态：做完'));
    };
    const lines: string[] = [];
    const running = runCli(
      { task: '三条长命令', taskId: 't12', mode: 'ptc' },
      {
        settings,
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
        taskBridge: bridge,
        ptcRuntime,
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );
    await waitFor(() => lines.some((line) => line.includes('"type":"tool_execution_start"')));
    ticker.tick();
    await waitFor(() =>
      taskCalls(bridge.calls).some((call) => call.payload.action === 'heartbeat'),
    );
    const during = taskCalls(bridge.calls).find((call) => call.payload.action === 'heartbeat');
    // 三条 1500 秒加起来远超上限：封在 30 分钟，再长任务中心也不认。
    expect(during?.payload.input.doingTimeoutMs).toBe(30 * 60 * 1000);
    releaseRun({ ok: true });
    await running;
  });

  it('流事件让 doing 依次变化、doingSince 只在状态变时更新、first_event 记首个内容事件耗时', async () => {
    const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
    const bridge = fakeTaskBridge();
    const ticker = manualTicker();
    const firstStream = createAssistantMessageEventStream();
    let turns = 0;
    let releaseRun: (result: PtcRunResult) => void = () => undefined;
    const runGate = new Promise<PtcRunResult>((resolve) => {
      releaseRun = resolve;
    });
    const streamFn: StreamFn = () => {
      turns += 1;
      if (turns === 1) return firstStream;
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: 'start', partial: message({ content: [], stopReason: 'stop' }) });
        stream.push({ type: 'done', reason: 'stop', message: replyOf('状态：做完') });
      });
      return stream;
    };
    const lines: string[] = [];
    const running = runCli(
      { task: '算一下', taskId: 't', mode: 'ptc' },
      {
        settings,
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
        taskBridge: bridge,
        ptcRuntime: { run: () => runGate },
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );
    const lastBeat = (): Record<string, unknown> | undefined =>
      taskCalls(bridge.calls)
        .filter((call) => call.payload.action === 'heartbeat')
        .at(-1)?.payload.input;
    const beat = async (): Promise<void> => {
      ticker.tick();
      await sleep(0);
    };
    const until = async (check: () => boolean, rounds = 400): Promise<void> => {
      for (let i = 0; i < rounds && !check(); i += 1) await sleep(5);
      if (!check()) throw new Error('等太久了');
    };

    // 1) 请求已发出、第一个流事件前：等模型回话。
    await until(() => turns >= 1);
    await beat();
    expect(lastBeat()?.['doing']).toBe('等模型回话');
    const sinceWait = lastBeat()?.['doingSince'] as number;

    // 2) start 只是响应头：不算首个内容事件，不记 first_event。
    await sleep(40);
    firstStream.push({ type: 'start', partial: message({ content: [], stopReason: 'stop' }) });
    await sleep(20);
    expect(lines.some((line) => line.includes('"type":"first_event"'))).toBe(false);

    // 3) 首个内容事件（思考增量）才记 first_event，耗时从 turn_start 起算；模型在想，doingSince 更新。
    firstStream.push({
      type: 'thinking_delta',
      contentIndex: 0,
      delta: '想',
      partial: message({ content: [{ type: 'thinking', thinking: '想' }], stopReason: 'stop' }),
    });
    await until(() => lines.some((line) => line.includes('"type":"first_event"')));
    const firstEvent = lines.map(parseLog).find((e) => e.type === 'first_event') as
      { type: string; ms: number } | undefined;
    expect(firstEvent?.ms).toBeGreaterThanOrEqual(30);
    expect(firstEvent?.ms).toBeLessThan(1000);
    await sleep(20);
    await beat();
    expect(lastBeat()?.['doing']).toBe('模型在想');
    const sinceThink = lastBeat()?.['doingSince'] as number;
    expect(sinceThink).toBeGreaterThanOrEqual(sinceWait);

    // 4) 再来一条思考增量：状态没变，doingSince 不动。
    await sleep(20);
    firstStream.push({
      type: 'thinking_delta',
      contentIndex: 0,
      delta: '法',
      partial: message({ content: [{ type: 'thinking', thinking: '想法' }], stopReason: 'stop' }),
    });
    await sleep(20);
    await beat();
    expect(lastBeat()?.['doing']).toBe('模型在想');
    expect(lastBeat()?.['doingSince']).toBe(sinceThink);

    // 5) 正文增量：在写回复；状态变了，doingSince 更新。
    await sleep(20);
    firstStream.push({
      type: 'text_delta',
      contentIndex: 0,
      delta: '写',
      partial: message({ content: [{ type: 'text', text: '写' }], stopReason: 'stop' }),
    });
    await sleep(20);
    await beat();
    expect(lastBeat()?.['doing']).toBe('在写回复');
    expect(lastBeat()?.['doingSince'] as number).toBeGreaterThan(sinceThink);

    // 6) 工具调用随 done 到达、工具执行中：报工具名。
    firstStream.push({
      type: 'done',
      reason: 'stop',
      message: message({
        stopReason: 'toolUse',
        content: [
          {
            type: 'toolCall',
            id: 'tc',
            name: RUN_CODE_TOOL_NAME,
            arguments: { code: 'inspect(1)', description: '算一下' },
          },
        ] as AssistantMessage['content'],
      }),
    });
    await until(() => lines.some((line) => line.includes('"type":"tool_execution_start"')));
    await beat();
    expect(String(lastBeat()?.['doing'])).toContain(RUN_CODE_TOOL_NAME);

    releaseRun({ ok: true });
    await running;
  });
  it('会话结束后不再报平安', async () => {
    const bridge = fakeTaskBridge();
    const ticker = manualTicker();
    const gated = gatedStream();
    const running = runCli(
      { task: '改一行', taskId: 't12' },
      {
        settings,
        streamFn: gated.streamFn,
        sessionsDir: tempSessionsDir(),
        log: () => undefined,
        taskBridge: bridge,
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );
    await waitFor(() => bridge.calls.some((call) => call.payload.action === 'startBySelf'));
    ticker.tick();
    await waitFor(() =>
      taskCalls(bridge.calls).some((call) => call.payload.action === 'heartbeat'),
    );
    expect(
      taskCalls(bridge.calls).filter((call) => call.payload.action === 'heartbeat'),
    ).toHaveLength(1);
    gated.release(replyOf('状态：做完'));
    await running;
    ticker.tick();
    expect(
      taskCalls(bridge.calls).filter((call) => call.payload.action === 'heartbeat'),
    ).toHaveLength(1);
    expect(ticker.clears()).toBeGreaterThanOrEqual(1);
  });

  it('报平安失败只记一行，不退出，连续失败也照常干活', async () => {
    const bridge = fakeTaskBridge();
    const ticker = manualTicker();
    let beats = 0;
    const rawSend = bridge.sendCommand;
    bridge.sendCommand = (command: unknown) => {
      if ((command as TaskCommand).payload.action === 'heartbeat') {
        beats += 1;
        return Promise.reject(new Error('桥暂时不通'));
      }
      return rawSend(command);
    };
    const lines: string[] = [];
    const gated = gatedStream();
    const running = runCli(
      { task: '改一行', taskId: 't12' },
      {
        settings,
        streamFn: gated.streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
        taskBridge: bridge,
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );
    await waitFor(() => bridge.calls.some((call) => call.payload.action === 'startBySelf'));
    ticker.tick();
    ticker.tick();
    await waitFor(() => beats >= 2);
    await waitFor(
      () =>
        lines.filter((line) => line.includes('"action":"heartbeat"') && line.includes('"ok":false'))
          .length >= 2,
    );
    gated.release(replyOf('状态：做完'));
    expect(await running).toBe(0);
  });

  // 双向哨兵环路：预警上报 + 心跳消费上级遥控。
  it('看门狗首次重发预警立即上报任务中心，心跳间隔不加快', async () => {
    const bridge = fakeTaskBridge();
    const ticker = manualTicker();
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      // 第一炮一个事件都不给：触发首包重试预警；第二炮正常回话。
      if (calls === 1) return createAssistantMessageEventStream();
      return streamOf(replyOf('状态：做完'));
    };
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn,
        taskBridge: bridge,
        timeoutMs: 10,
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );

    expect(code).toBe(0);
    const alert = bridge.calls.find((call) => call.payload.action === 'watchAlert');
    expect(alert?.payload.input.kind).toBe('watchdog_first_event_retry');
    expect(String(alert?.payload.input.reason)).toContain('首个内容事件');
    expect(alert?.payload.input.elapsedMs).toBeGreaterThanOrEqual(0);
    // 预警一上报只立刻补发一次心跳，间隔照旧 30 秒：改成 5 秒一跳会在任务中心变慢时越堵越密（2026-12-09）。
    expect(ticker.intervalMs()).toBe(30_000);
  });

  it('ptc 用 alert_only 看门狗，子程序预警直接上报而不中止', async () => {
    const bridge = fakeTaskBridge();
    const seenModes: unknown[] = [];
    const runtime: PtcRuntime = {
      run(request) {
        seenModes.push(request.watchMode);
        request.onAlert?.({
          kind: 'total',
          elapsedMs: 1_234,
          limitMs: 1_000,
          message: '程序已到总时限',
        });
        return Promise.resolve({ ok: true });
      },
    };
    let turns = 0;
    const streamFn: StreamFn = () => {
      turns += 1;
      if (turns === 1) {
        return streamOf(
          message({
            stopReason: 'toolUse',
            content: [
              {
                type: 'toolCall',
                id: 'tc-ptc-1',
                name: RUN_CODE_TOOL_NAME,
                arguments: { code: 'inspect(1)', description: '算一下' },
              },
            ] as AssistantMessage['content'],
          }),
        );
      }
      return streamOf(replyOf('状态：做完'));
    };
    const code = await runWithTask(
      { taskId: 't12' },
      { streamFn, taskBridge: bridge, mode: 'ptc', ptcRuntime: runtime },
    );

    expect(code).toBe(0);
    expect(seenModes).toEqual(['alert_only']);
    const alert = bridge.calls.find((call) => call.payload.action === 'watchAlert');
    expect(alert?.payload.input).toMatchObject({
      kind: 'ptc_total',
      elapsedMs: 1_234,
    });
    expect(String(alert?.payload.input.detail)).toContain('只报警');
  });

  it('心跳带回 stop_command：停掉当前 ptc 命令、转达指导意见并回 ackCommandSeq', async () => {
    const calls: TaskCommand[] = [];
    let commandGiven = false;
    let runtimeStarted = false;
    const bridge = {
      calls,
      sendCommand(command: unknown) {
        const sent = command as TaskCommand;
        calls.push(sent);
        const watchCommand =
          sent.payload.action === 'heartbeat' && runtimeStarted && !commandGiven
            ? {
                seq: 7,
                action: 'stop_command',
                guidance: '改用只读命令，不要写仓库',
              }
            : undefined;
        if (watchCommand !== undefined) commandGiven = true;
        return Promise.resolve(taskReply(sent, { ok: true, error: '' }, { watchCommand }));
      },
    };
    const ticker = manualTicker();
    let aborted = false;
    let runtimeDone: (value: PtcRunResult) => void = () => undefined;
    const runtimeGate = new Promise<PtcRunResult>((resolve) => {
      runtimeDone = resolve;
    });
    const runtime: PtcRuntime = {
      async run(request) {
        runtimeStarted = true;
        request.signal?.addEventListener(
          'abort',
          () => {
            aborted = true;
            runtimeDone({ ok: false, error: '上级叫停' });
          },
          { once: true },
        );
        return runtimeGate;
      },
    };
    let turns = 0;
    let lastMessages: unknown[] = [];
    const streamFn: StreamFn = (_model, context) => {
      turns += 1;
      if (turns === 1) {
        return streamOf(
          message({
            stopReason: 'toolUse',
            content: [
              {
                type: 'toolCall',
                id: 'tc-stop-1',
                name: RUN_CODE_TOOL_NAME,
                arguments: { code: 'inspect(1)', description: '跑一条会被叫停的命令' },
              },
            ] as AssistantMessage['content'],
          }),
        );
      }
      lastMessages = context.messages;
      return streamOf(replyOf('状态：做完'));
    };
    const lines: string[] = [];
    const running = runCli(
      { task: '改一行', taskId: 't12', mode: 'ptc' },
      {
        settings,
        streamFn,
        sessionsDir: tempSessionsDir(),
        log: (line) => lines.push(line),
        taskBridge: bridge,
        ptcRuntime: runtime,
        gitRun: fakeGit(),
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );

    await waitFor(() => runtimeStarted);
    ticker.tick();
    await waitFor(() => aborted);
    await waitFor(() => lastMessages.length > 0);
    const relays = JSON.stringify(lastMessages);
    expect(await running).toBe(0);
    expect(aborted).toBe(true);
    expect(relays).toContain('改用只读命令，不要写仓库');
    expect(relays).toContain('禁止原样重跑');
    const acked = calls.filter(
      (call) => call.payload.action === 'heartbeat' && call.payload.input['ackCommandSeq'] === 7,
    );
    expect(acked.length).toBeGreaterThan(0);
    // 当前命令被叫停后照常收尾，不误判成没做完。
    expect(calls.some((call) => call.payload.action === 'submit')).toBe(true);
    expect(lines.some((line) => line.includes('"type":"watch_command"'))).toBe(true);
  });

  it('心跳带回 stop_session：优雅停会话，按指导意见放回并保留现场', async () => {
    const calls: TaskCommand[] = [];
    let commandGiven = false;
    const bridge = {
      calls,
      sendCommand(command: unknown) {
        const sent = command as TaskCommand;
        calls.push(sent);
        const watchCommand =
          sent.payload.action === 'heartbeat' && !commandGiven
            ? { seq: 9, action: 'stop_session', guidance: '上级叫停：留现场' }
            : undefined;
        if (watchCommand !== undefined) commandGiven = true;
        return Promise.resolve(taskReply(sent, { ok: true, error: '' }, { watchCommand }));
      },
    };
    const ticker = manualTicker();
    const gated = gatedStream();
    const running = runCli(
      { task: '改一行', taskId: 't12' },
      {
        settings,
        streamFn: gated.streamFn,
        sessionsDir: tempSessionsDir(),
        log: () => undefined,
        taskBridge: bridge,
        gitRun: fakeGit(),
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );
    await waitFor(() => calls.some((call) => call.payload.action === 'heartbeat'));
    ticker.tick();
    await waitFor(() => calls.some((call) => call.payload.input['ackCommandSeq'] === 9));
    gated.release(replyOf('还在做'));
    expect(await running).toBe(1);
    const requeue = calls.find((call) => call.payload.action === 'requeue');
    expect(requeue?.payload.input.reason).toBe('上级叫停：留现场');
    expect(calls.some((call) => call.payload.action === 'submit')).toBe(false);
  });

  it('心跳带回 retry_request：只重问当前这一次，会话继续、已读内容不丢', async () => {
    const calls: TaskCommand[] = [];
    let commandGiven = false;
    let streamCalls = 0;
    const bridge = {
      calls,
      sendCommand(command: unknown) {
        const sent = command as TaskCommand;
        calls.push(sent);
        // 等模型请求真的发出、看门狗交出 retryNow 控制口后才带定夺。
        const watchCommand =
          sent.payload.action === 'heartbeat' && streamCalls >= 1 && !commandGiven
            ? { seq: 11, action: 'retry_request', guidance: '首包后断流，重问一次' }
            : undefined;
        if (watchCommand !== undefined) commandGiven = true;
        return Promise.resolve(taskReply(sent, { ok: true, error: '' }, { watchCommand }));
      },
    };
    const ticker = manualTicker();
    // 首炮挂住不放：收到定夺时模型请求还在等；看门狗会中止它并原样重发同一请求。
    const streamFn: StreamFn = () => {
      streamCalls += 1;
      if (streamCalls > 2) return streamOf(replyOf('状态：做完，重问成功'));
      const stream = createAssistantMessageEventStream();
      if (streamCalls === 2) {
        queueMicrotask(() => {
          stream.push({ type: 'start', partial: message({ content: [], stopReason: 'stop' }) });
          stream.push({ type: 'done', reason: 'stop', message: replyOf('状态：做完，重问成功') });
        });
      }
      return stream;
    };
    const lines: string[] = [];
    const running = runWithTask(
      { taskId: 't12' },
      {
        streamFn,
        log: (line) => lines.push(line),
        taskBridge: bridge,
        gitRun: fakeGit(),
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );
    // 等模型请求真的发出（看门狗这时才交出 retryNow 控制口）再让心跳带回定夺。
    await waitFor(() => streamCalls >= 1);
    ticker.tick();
    await waitFor(() =>
      lines.some(
        (line) => line.includes('"type":"watch_command"') && line.includes('retry_request'),
      ),
    );
    await waitFor(() => streamCalls >= 2);
    ticker.tick();
    expect(streamCalls).toBe(2);
    expect(await running).toBe(0);
    // 定夺到达后看门狗中止原请求、原样重发：同一会话继续，日志留下 retry-now，不停止也不放回。
    expect(
      lines.some(
        (line) =>
          line.includes('"type":"watch_command"') &&
          line.includes('retry_request') &&
          !line.includes('ignored'),
      ),
    ).toBe(true);
    expect(lines.some((line) => line.includes('"reason":"retry-now"'))).toBe(true);
    expect(calls.some((call) => call.payload.action === 'requeue')).toBe(false);
    expect(calls.some((call) => call.payload.action === 'submit')).toBe(true);
  });

  it('没有在等的请求时收到 retry_request 就忽略并写一行日志', async () => {
    const calls: TaskCommand[] = [];
    let commandGiven = false;
    const bridge = {
      calls,
      sendCommand(command: unknown) {
        const sent = command as TaskCommand;
        calls.push(sent);
        const watchCommand =
          sent.payload.action === 'heartbeat' && !commandGiven
            ? { seq: 12, action: 'retry_request', guidance: '会话已经收工' }
            : undefined;
        if (watchCommand !== undefined) commandGiven = true;
        return Promise.resolve(taskReply(sent, { ok: true, error: '' }, { watchCommand }));
      },
    };
    const ticker = manualTicker();
    const lines: string[] = [];
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn: () => streamOf(replyOf('状态：做完，已经收工')),
        log: (line) => lines.push(line),
        taskBridge: bridge,
        gitRun: fakeGit(),
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );
    // 会话先做完、控制口已清，定夺到达时忽略，不重发请求也不停会话。
    ticker.tick();
    expect(code).toBe(0);
    expect(
      lines.some(
        (line) => line.includes('"type":"retry_request"') && line.includes('"ignored":true'),
      ),
    ).toBe(true);
    expect(lines.some((line) => line.includes('"reason":"retry-now"'))).toBe(false);
  });

  it('复读第二次命中只报警挂起，收到 continue 放行后继续完成', async () => {
    const calls: TaskCommand[] = [];
    let alertSent = false;
    let commandGiven = false;
    const bridge = {
      calls,
      sendCommand(command: unknown) {
        const sent = command as TaskCommand;
        calls.push(sent);
        if (sent.payload.action === 'watchAlert') alertSent = true;
        const watchCommand =
          sent.payload.action === 'heartbeat' && alertSent && !commandGiven
            ? { seq: 3, action: 'continue', guidance: '换个做法继续' }
            : undefined;
        if (watchCommand !== undefined) commandGiven = true;
        return Promise.resolve(taskReply(sent, { ok: true, error: '' }, { watchCommand }));
      },
    };
    const ticker = manualTicker();
    const runtime: PtcRuntime = {
      run() {
        return Promise.resolve({ ok: true });
      },
    };
    let turns = 0;
    const repeatedCalls = (turn: number): AssistantMessage =>
      message({
        stopReason: 'toolUse',
        content: Array.from({ length: 5 }, (_unused, index) => ({
          type: 'toolCall' as const,
          id: 'tc-repeat-' + turn + '-' + index,
          name: RUN_CODE_TOOL_NAME,
          arguments: { code: 'inspect(1)', description: '反复同一件事' },
        })),
      });
    const streamFn: StreamFn = () => {
      turns += 1;
      if (turns <= 2) return streamOf(repeatedCalls(turns));
      return streamOf(replyOf('状态：做完，上级放行后换了做法'));
    };
    const code = await runWithTask(
      { taskId: 't12' },
      {
        streamFn,
        taskBridge: bridge,
        mode: 'ptc',
        ptcRuntime: runtime,
        setIntervalFn: ticker.setIntervalFn,
        clearIntervalFn: ticker.clearIntervalFn,
      },
    );

    expect(code).toBe(0);
    const alert = calls.find((call) => call.payload.action === 'watchAlert');
    expect(alert?.payload.input.kind).toBe('repeat_loop');
    expect(String(alert?.payload.input.reason)).toContain('工具循环');
    expect(calls.filter((call) => call.payload.action === 'error').length).toBe(0);
    expect(ticker.intervalMs()).toBe(30_000);
    expect(turns).toBeGreaterThanOrEqual(3);
    expect(calls.some((call) => call.payload.action === 'submit')).toBe(true);
  });

  // 任务中心管道是 Windows 命名管道，别的系统上没有这根东西。
  it.skipIf(process.platform !== 'win32')('真的连上管道时按协议收发，命令经管道走', async () => {
    const server = await startTaskPipeServer();
    const previous = process.env.FENG_MCP_PIPE;
    process.env.FENG_MCP_PIPE = server.path;
    try {
      const code = await runWithTask(
        { taskId: 't12' },
        { streamFn: () => streamOf(replyOf('状态：做完，改好了')) },
      );

      expect(code).toBe(0);
      expect(actionsOf(server.received)).toEqual(['startBySelf', 'submit']);
    } finally {
      if (previous === undefined) delete process.env.FENG_MCP_PIPE;
      else process.env.FENG_MCP_PIPE = previous;
      await server.close();
    }
  });
});

describe('思考程度发请求', () => {
  /** 真跑一次 cli 截下首轮模型和选项，再用假 fetch 写出请求体，看实际发出去的思考参数。 */
  async function bodyWith(
    modelOverrides: Partial<Settings['模型']>,
    env?: Record<string, string | undefined>,
  ): Promise<Record<string, unknown>> {
    let captured:
      | {
          model: Model<string>;
          context: { messages: unknown[] };
          options: Record<string, unknown>;
        }
      | undefined;
    await runCli(
      { task: '读文件' },
      {
        settings: { ...settings, 模型: { ...settings.模型, ...modelOverrides } },
        ...(env === undefined ? {} : { env }),
        sessionsDir: tempSessionsDir(),
        log: () => undefined,
        streamFn: (model, context, options) => {
          captured ??= {
            model: model as unknown as Model<string>,
            context: context as unknown as { messages: unknown[] },
            options: options as unknown as Record<string, unknown>,
          };
          return streamOf(message({ content: [{ type: 'text', text: '状态：做完' }] }));
        },
      },
    );
    if (captured === undefined) throw new Error('没有拿到要截的请求');
    let body = '';
    const fetchStub = (_url: unknown, init?: { body?: unknown }) => {
      body = typeof init?.body === 'string' ? init.body : '';
      return Promise.resolve(
        new Response('{"type":"error","error":{"type":"invalid_request_error","message":"stop"}}', {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
      );
    };
    const stream = streamSimple(captured.model, captured.context as never, {
      ...captured.options,
      apiKey: 'test-key-not-real',
      fetch: fetchStub,
    });
    for await (const event of stream) void event;
    return JSON.parse(body) as Record<string, unknown>;
  }

  it('自动时请求里没有 thinking 字段', async () => {
    const body = await bodyWith({});
    expect(body.thinking).toBeUndefined();
  });

  it('none 时发关思考', async () => {
    const body = await bodyWith({ 思考程度: 'none' });
    expect(body.thinking).toEqual({ type: 'disabled' });
  });

  it('medium 时带对应档', async () => {
    const body = await bodyWith({ 思考程度: 'medium' });
    expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 8192, display: 'summarized' });
  });

  it('派活带来的路线档盖过设置里的档', async () => {
    const body = await bodyWith({ 思考程度: 'low' }, { [FENG_THINKING_LEVEL_ENV]: 'high' });
    expect(body.thinking).toMatchObject({ type: 'enabled', budget_tokens: 16384 });
  });
});
