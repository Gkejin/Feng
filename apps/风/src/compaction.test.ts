// 上下文压缩的测试：估算与切点、默认按原样发请求不主动压、上游报超长时压一次再重发、length 截断自动续写。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Message,
} from '@earendil-works/pi-ai';
import { runCli, type Settings } from './cli.ts';
import type { AgentMessage, StreamFn } from '@feng/agent-core';
import {
  collectFileOps,
  compactionThreshold,
  createCompactor,
  defaultCompactionSettings,
  estimateContextSize,
  estimateContextTokens,
  estimateTextTokens,
  findCutPoint,
  inheritFileOps,
  isLengthEmptyReply,
  MAX_COMPACTIONS_PER_WINDOW,
  measureContextSize,
  type CompactionWarning,
} from './compaction.ts';
import { MAX_LENGTH_CONTINUATIONS } from './watchdog.ts';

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

const SUMMARY_TEXT = [
  '## 目标',
  '给执行器风补上上下文压缩，长活不再因上下文塞满而停。',
  '## 已改或新建的文件',
  '- D:\\repo\\feng\\apps\\风\\src\\compaction.ts（新建）',
  '## 做过的决定',
  '照 pi 编程助手的阈值与摘要模板，token 估算改成中文按字计。',
  '## 未完成的事',
  '还要跑现有测试和类型检查。',
  '## 最近一次报错',
  '无',
  '## 关键约束',
  '不改设置.json 里的模型、地址和密钥。',
].join('\n');

const CHANGED_IN_PRIOR = 'D:\\repo\\feng\\apps\\风\\src\\cli.ts';
const READ_IN_PRIOR = 'D:\\repo\\feng\\docs\\compaction.md';

/** 上一份摘要：正文的「已改或新建」段，加上 summaryMessageText 追加的两段清单。 */
const PRIOR_SUMMARY = [
  '[上下文摘要] 较早的对话已压缩，摘要如下；最近几轮原始消息仍在后面。',
  '',
  '## 目标',
  '修上下文压缩的文件继承。',
  '## 已改或新建的文件',
  `- ${CHANGED_IN_PRIOR}（修改）`,
  '## 做过的决定',
  '按段落分开继承。',
  '## 未完成的事',
  '跑测试。',
  '## 最近一次报错',
  '无',
  '## 关键约束',
  '不改设置。',
  '',
  '摘要附带的文件清单（改过或新建）：',
  `- ${CHANGED_IN_PRIOR}`,
  '',
  '读过的文件：',
  `- ${READ_IN_PRIOR}`,
].join('\n');

function assistantMessage(
  content: AssistantMessage['content'],
  stopReason: AssistantMessage['stopReason'] = 'stop',
): AssistantMessage {
  return {
    role: 'assistant',
    content,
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
    stopReason,
    timestamp: Date.now(),
  };
}

function streamOf(
  final: AssistantMessage,
  kind: 'done' | 'error' = 'done',
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: 'start', partial: assistantMessage([], 'stop') });
    if (kind === 'done') {
      stream.push({ type: 'done', reason: 'stop', message: final });
    } else {
      stream.push({ type: 'error', reason: 'error', error: final });
    }
  });
  return stream;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function tempSessionsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-compaction-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 造一段远超窗口的历史：12 轮、每轮约 1.8 万 token 中文，中间夹一次写文件。 */
function largeHistory(turns = 12, chars = 9000): AgentMessage[] {
  const messages: AgentMessage[] = [];
  for (let i = 0; i < turns; i++) {
    messages.push({
      role: 'user',
      content: [{ type: 'text', text: `第 ${i} 轮：继续处理文件。${'甲'.repeat(chars)}` }],
      timestamp: i * 10,
    });
    if (i === 3) {
      messages.push(
        assistantMessage([
          { type: 'text', text: '先写出压缩模块。' },
          {
            type: 'toolCall',
            id: 'tc-write',
            name: 'write',
            arguments: {
              path: 'D:\\repo\\feng\\apps\\风\\src\\compaction.ts',
              content: 'export const x = 1;',
            },
          },
        ]),
      );
      messages.push({
        role: 'toolResult',
        toolCallId: 'tc-write',
        toolName: 'write',
        content: [{ type: 'text', text: '已写入 compaction.ts' }],
        isError: false,
        timestamp: i * 10 + 1,
      } as unknown as AgentMessage);
      continue;
    }
    messages.push(
      assistantMessage([{ type: 'text', text: `第 ${i} 轮完成。${'乙'.repeat(chars)}` }]),
    );
  }
  return messages;
}

function seedSession(history: AgentMessage[]): { sessionsDir: string; sessionId: string } {
  const sessionsDir = tempSessionsDir();
  const sessionId = 'resume-session';
  const lines = history.map((message) => JSON.stringify(message));
  writeFileSync(join(sessionsDir, `${sessionId}.jsonl`), `${lines.join('\n')}\n`);
  return { sessionsDir, sessionId };
}

const isSummaryRequest = (context: { messages?: unknown }): boolean =>
  JSON.stringify(context.messages ?? []).includes('压成一份摘要');

describe('估算与切点', () => {
  it('中文按字计、英文按四字符计，不被低估', () => {
    expect(estimateTextTokens('压缩')).toBe(2);
    expect(estimateTextTokens('abcd')).toBe(1);
    expect(estimateTextTokens('压缩abcd')).toBe(3);
  });

  it('切点不落在工具结果上，也不把历史全压光', () => {
    const messages = largeHistory(6, 200);
    const cut = findCutPoint(messages, 2000);
    expect(cut).toBeGreaterThan(0);
    expect(messages[cut].role).not.toBe('toolResult');
    expect(cut).toBeLessThan(messages.length);
  });

  it('从工具调用里抽出改过和读过的文件', () => {
    const files = collectFileOps(largeHistory(6, 100));
    expect(files.changed).toContain('D:\\repo\\feng\\apps\\风\\src\\compaction.ts');
  });

  it('整段历史估算超过窗口阈值', () => {
    const history = largeHistory();
    const estimated = estimateContextTokens(history).tokens;
    expect(history.length, `messages=${history.length}`).toBe(25);
    expect(estimated, `estimated=${estimated}`).toBeGreaterThan(163904);
  });

  it('识别空正文的 length 返回', () => {
    expect(isLengthEmptyReply(assistantMessage([], 'length'))).toBe(true);
    expect(isLengthEmptyReply(assistantMessage([{ type: 'text', text: '有正文' }], 'length'))).toBe(
      false,
    );
    expect(isLengthEmptyReply(assistantMessage([], 'stop'))).toBe(false);
  });
});

describe('继承上一份摘要的文件清单', () => {
  it('改过或新建的进 changed，只读过的进 read', () => {
    const inherited = inheritFileOps(PRIOR_SUMMARY);
    expect(inherited.changed).toEqual([CHANGED_IN_PRIOR]);
    expect(inherited.read).toEqual([READ_IN_PRIOR]);
  });

  it('二次压缩后读过的文件仍在读过，不在改过', async () => {
    const compactor = createCompactor({
      model: { contextWindow: 200000 } as unknown as Parameters<typeof createCompactor>[0]['model'],
      streamFn: (_model, context) => {
        if (isSummaryRequest(context)) {
          return streamOf(assistantMessage([{ type: 'text', text: '## 目标\n接着干。' }]));
        }
        return streamOf(assistantMessage([{ type: 'text', text: '不该走到这里' }]));
      },
      settings: { contextWindow: 200000, reserveTokens: 36096, keepRecentTokens: 20000 },
    });
    const history: AgentMessage[] = [
      { role: 'user', content: [{ type: 'text', text: PRIOR_SUMMARY }], timestamp: 0 },
      ...largeHistory(6, 9000),
    ];
    const outcome = await compactor.compact(history, { force: true });
    if (outcome === null) throw new Error('压缩没有发生');

    expect(outcome.files.changed).toContain(CHANGED_IN_PRIOR);
    expect(outcome.files.changed).not.toContain(READ_IN_PRIOR);
    expect(outcome.files.read).toContain(READ_IN_PRIOR);

    const parts = outcome.messages[0]?.content as { type: string; text?: string }[] | undefined;
    const text = parts?.find((part) => part.type === 'text')?.text ?? '';
    const changedSection =
      text.split('摘要附带的文件清单（改过或新建）：')[1]?.split('读过的文件：')[0] ?? '';
    const readSection = text.split('读过的文件：')[1] ?? '';
    expect(changedSection).toContain(CHANGED_IN_PRIOR);
    expect(changedSection).not.toContain(READ_IN_PRIOR);
    expect(readSection).toContain(READ_IN_PRIOR);
  });
});

describe('默认不按窗口压缩', () => {
  it('历史远超阈值也照原样发请求，不主动压、不发摘要请求', async () => {
    const history = largeHistory();
    const { sessionsDir, sessionId } = seedSession(history);
    const summaryRequests: Message[][] = [];
    const mainRequests: Message[][] = [];
    const streamFn: StreamFn = (_model, context) => {
      if (isSummaryRequest(context)) {
        summaryRequests.push(context.messages ?? []);
        return streamOf(assistantMessage([{ type: 'text', text: SUMMARY_TEXT }]));
      }
      mainRequests.push(context.messages ?? []);
      return streamOf(assistantMessage([{ type: 'text', text: '接着干完了' }]));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '接着干', session: sessionId, mode: 'classic' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    // 默认不压：整个历史原样丢给上游，压不压交给上游（Magpie 已设 512k）。
    expect(code).toBe(0);
    expect(summaryRequests).toHaveLength(0);
    expect(mainRequests).toHaveLength(1);
    // 请求里还是完整的历史：25 条种子 + 任务开头那句用户话，早期内容都还在。
    expect(mainRequests[0]).toHaveLength(history.length + 1);
    expect(JSON.stringify(mainRequests[0])).toContain('第 0 轮');
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.some((event) => event.type === 'compaction')).toBe(false);
  });
});

describe('length 截断自动续写（不按窗口压缩）', () => {
  it('第一次 length 空正文时接着写，第二次成功，不压缩', async () => {
    const history = largeHistory();
    const { sessionsDir, sessionId } = seedSession(history);
    let mainCalls = 0;
    const streamFn: StreamFn = (_model, context) => {
      if (isSummaryRequest(context)) {
        return streamOf(assistantMessage([{ type: 'text', text: SUMMARY_TEXT }]));
      }
      mainCalls += 1;
      if (mainCalls === 1) return streamOf(assistantMessage([], 'length'));
      return streamOf(assistantMessage([{ type: 'text', text: '压缩后接着干完了' }]));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '接着干', session: sessionId, mode: 'classic' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(mainCalls).toBe(2);
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    const reasons = events
      .filter((event) => event.type === 'compaction')
      .map((event) => event.reason);
    // length 不再触发压缩：续写一次拿到完整正文就收工。
    expect(reasons).toHaveLength(0);
    const final = events
      .filter((event) => event.type === 'message_end')
      .map((event) => event.message as AssistantMessage)
      .filter((message) => message.role === 'assistant')
      .at(-1);
    expect(final?.stopReason).toBe('stop');
    expect(JSON.stringify(final?.content)).toContain('压缩后接着干完了');
  });

  it('续写到次数上限还是空正文时，带着原因结束', async () => {
    const history = largeHistory();
    const { sessionsDir, sessionId } = seedSession(history);
    let mainCalls = 0;
    const streamFn: StreamFn = (_model, context) => {
      if (isSummaryRequest(context)) {
        return streamOf(assistantMessage([{ type: 'text', text: SUMMARY_TEXT }]));
      }
      mainCalls += 1;
      return streamOf(assistantMessage([], 'length'));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '接着干', session: sessionId, mode: 'classic' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(1);
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    const retryReasons = events
      .filter((event) => event.type === 'compaction')
      .map((event) => event.reason);
    expect(retryReasons.filter((reason) => reason === 'length-empty')).toHaveLength(2);
    const error = events.find((event) => event.type === 'error');
    expect(String(error?.message)).toContain('仍返回 length 且没有正文');
    // 每轮先自动续写 MAX_LENGTH_CONTINUATIONS 次，仍为空才走一次兜底压缩；共三轮。
    expect(mainCalls).toBe(3 * (MAX_LENGTH_CONTINUATIONS + 1));
  });

  it('三次 length 截断后都恢复正常回复时，第三次仍压缩重试而不中止', async () => {
    const history = largeHistory();
    const { sessionsDir, sessionId } = seedSession(history);
    let mainCalls = 0;
    const streamFn: StreamFn = (_model, context) => {
      if (isSummaryRequest(context)) {
        return streamOf(assistantMessage([{ type: 'text', text: SUMMARY_TEXT }]));
      }
      mainCalls += 1;
      // 每轮 length 截断先自动续写满 MAX_LENGTH_CONTINUATIONS 次（4 次请求），仍为空才压缩。
      const lengthRound = mainCalls <= 14 && mainCalls % 5 !== 0;
      if (lengthRound) return streamOf(assistantMessage([], 'length'));
      // 前两轮压缩后只回打算、没交结果，外层会催两次接着干；第三轮回正式结果收尾。
      if (mainCalls === 5 || mainCalls === 10) {
        return streamOf(assistantMessage([{ type: 'text', text: '我先看看下一步怎么处理' }]));
      }
      return streamOf(
        assistantMessage([{ type: 'text', text: '全部做完，测试通过，改动已提交。' }]),
      );
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '接着干', session: sessionId, mode: 'classic' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    const emptyCompactions = events.filter(
      (event) => event.type === 'compaction' && event.reason === 'length-empty',
    );
    // 三轮都是「length → 压缩 → 正常回复」，每次压缩后计数清零，所以三轮都压了，没在第三次中止。
    expect(emptyCompactions).toHaveLength(3);
    expect(events.some((event) => event.type === 'error')).toBe(false);
    const final = events
      .filter((event) => event.type === 'message_end')
      .map((event) => event.message as AssistantMessage)
      .filter((message) => message.role === 'assistant')
      .at(-1);
    expect(JSON.stringify(final?.content)).toContain('全部做完，测试通过');
    expect(mainCalls).toBe(3 * (MAX_LENGTH_CONTINUATIONS + 1) + 3);
  });
});

describe('触发只看这一次真要发出去的上下文', () => {
  it('单次最多输出配得比窗口还大时，阈值不会算成负数', () => {
    // 现场 设置.json：窗口 200000，单次最多输出 384000。
    const siteSettings = defaultCompactionSettings({ contextWindow: 200000, maxTokens: 384000 });
    expect(siteSettings.reserveTokens).toBeGreaterThan(200000);
    // 裸算会是 -188096，兜底后是窗口的一半。
    expect(compactionThreshold(siteSettings)).toBe(100000);
    expect(
      compactionThreshold({ contextWindow: 200000, reserveTokens: 36096, keepRecentTokens: 20000 }),
    ).toBe(163904);
    // 窗口没配：不压。
    expect(
      compactionThreshold({ contextWindow: 0, reserveTokens: 4096, keepRecentTokens: 20000 }),
    ).toBe(Number.POSITIVE_INFINITY);
  });

  it('四万多 token 的现场不再每轮都压', async () => {
    const siteSettings: Settings = {
      ...settings,
      模型: { ...settings.模型, 单次最多输出: 384000 },
    };
    // 约 4.2 万 token：与现场「四万多就触发」同量级。
    const history = largeHistory(2, 10500);
    const estimated = estimateContextSize(history);
    expect(estimated, `estimated=${estimated}`).toBeGreaterThan(40000);
    expect(estimated, `estimated=${estimated}`).toBeLessThan(163904);

    const { sessionsDir, sessionId } = seedSession(history);
    const summaryRequests: Message[][] = [];
    const mainRequests: Message[][] = [];
    const streamFn: StreamFn = (_model, context) => {
      if (isSummaryRequest(context)) {
        summaryRequests.push(context.messages ?? []);
        return streamOf(assistantMessage([{ type: 'text', text: SUMMARY_TEXT }]));
      }
      mainRequests.push(context.messages ?? []);
      return streamOf(assistantMessage([{ type: 'text', text: '接着干完了' }]));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '接着干', session: sessionId, mode: 'classic' },
      { settings: siteSettings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(summaryRequests).toHaveLength(0);
    expect(mainRequests).toHaveLength(1);
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.some((event) => event.type === 'compaction')).toBe(false);
  });
});

describe('压缩后的记录', () => {
  it('tokensAfter 按内容重算且明显变小，files 从工具调用里抽出来', async () => {
    // 摘要里故意不写任何文件路径：文件清单得靠工具调用抽，不能靠模型写。
    const plainSummary = [
      '## 目标',
      '把早期轮次压成摘要。',
      '## 已完成',
      '早期轮次已压成摘要。',
      '## 未完成的事',
      '还要跑测试与类型检查。',
      '## 关键约束',
      '不改设置.json 里的模型、地址和密钥。',
    ].join('\n');
    const history = largeHistory();
    const { sessionsDir, sessionId } = seedSession(history);
    let mainCalls = 0;
    const streamFn: StreamFn = (_model, context) => {
      if (isSummaryRequest(context)) {
        return streamOf(assistantMessage([{ type: 'text', text: plainSummary }]));
      }
      mainCalls += 1;
      // 第一次就回「上下文超长」，逼出一次兜底压缩，再重发成功。
      if (mainCalls === 1) return streamOf(overflowErrorMessage(), 'error');
      return streamOf(assistantMessage([{ type: 'text', text: '接着干完了' }]));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '接着干', session: sessionId, mode: 'classic' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    const compaction = events.find((event) => event.type === 'compaction');
    const before = compaction?.tokensBefore as number;
    const after = compaction?.tokensAfter as number;
    const files = (compaction?.files ?? []) as string[];
    expect(compaction?.reason).toBe('context-overflow');
    expect(before).toBeGreaterThan(163904);
    // 压掉一半以上，且不再是 tokensBefore 原样回填。
    expect(after).toBeLessThan(before * 0.5);
    expect(after).not.toBe(before);
    expect(files.length).toBeGreaterThan(0);
    expect(files).toContain('D:\\repo\\feng\\apps\\风\\src\\compaction.ts');
  });
});

describe('压缩次数保护', () => {
  it('同一窗口里压满次数后停手，并记一条警告', async () => {
    const warnings: CompactionWarning[] = [];
    const compactor = createCompactor({
      model: {
        contextWindow: 200000,
      } as unknown as Parameters<typeof createCompactor>[0]['model'],
      streamFn: (_model, context) => {
        if (isSummaryRequest(context)) {
          return streamOf(assistantMessage([{ type: 'text', text: SUMMARY_TEXT }]));
        }
        return streamOf(assistantMessage([{ type: 'text', text: '不该走到这里' }]));
      },
      settings: { contextWindow: 200000, reserveTokens: 36096, keepRecentTokens: 20000 },
      onWarning: (warning) => warnings.push(warning),
    });

    const base = largeHistory();
    const results: Awaited<ReturnType<typeof compactor.compact>>[] = [];
    for (let i = 0; i < MAX_COMPACTIONS_PER_WINDOW + 1; i++) {
      // 每次末尾补一条不同的消息，绕过「同一条历史不重复压」的判断。
      const messages: AgentMessage[] = [
        ...base,
        { role: 'user', content: [{ type: 'text', text: `第 ${i} 次补话` }], timestamp: 1000 + i },
      ];
      results.push(await compactor.compact(messages));
    }

    const compacted = results.filter((outcome) => outcome !== null);
    expect(compacted).toHaveLength(MAX_COMPACTIONS_PER_WINDOW);
    expect(results[MAX_COMPACTIONS_PER_WINDOW]).toBeNull();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.reason).toBe('too-frequent');
    expect(warnings[0]?.compactions).toBe(MAX_COMPACTIONS_PER_WINDOW);
  });
});

// 上游明确回「上下文超长」时，压缩一次再原样重发；同一轮再超长就报原错误，不反复压。
// 报文用 Anthropic 常见的形态（pi-ai 的 isContextOverflow 认它，出处见 overflow.js 注释）。
// —— 2026-11-21：上游明确回「上下文超长」时压一次再重发，同一轮只压一次 ——

// 报文用 Anthropic 常见的形态（pi-ai 的 isContextOverflow 认它，出处见 overflow.js 注释）。
function overflowErrorMessage(
  text = '400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 213462 tokens > 200000 maximum"}}',
): AssistantMessage {
  return {
    ...assistantMessage([{ type: 'text', text }], 'error'),
    errorMessage: text,
  };
}

/** 现场 U14d：Loomy 把超长压成一句通用 400，pi-ai 的关键词表认不出来。 */
function loomyGeneric400(): AssistantMessage {
  const message =
    'Loomy（讯飞）: Loomy 上游返回 400: {"error":{"message":"请求有误，请重试；若多次出现请更新应用版本","type":"invalid_request_error","param":null,"code":400,"metadata":{"provider_name":"iflytek-spark-loomy-2"}}}';
  return {
    ...assistantMessage([], 'error'),
    errorMessage: JSON.stringify({ error: { message, type: 'api_error' }, type: 'error' }),
  };
}

describe('上游报上下文超长时压一次再重发', () => {
  it('Loomy 通用 400 且上下文确实很长时按超长压一次再重发', async () => {
    const history = largeHistory();
    const { sessionsDir, sessionId } = seedSession(history);
    const summaryRequests: Message[][] = [];
    const mainRequests: Message[][] = [];
    const rejected = loomyGeneric400();
    const streamFn: StreamFn = (_model, context) => {
      if (isSummaryRequest(context)) {
        summaryRequests.push(context.messages ?? []);
        return streamOf(assistantMessage([{ type: 'text', text: SUMMARY_TEXT }]));
      }
      mainRequests.push(context.messages ?? []);
      if (mainRequests.length === 1) return streamOf(rejected, 'error');
      return streamOf(assistantMessage([{ type: 'text', text: '压缩后重发接着干完了' }]));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '接着干', session: sessionId, mode: 'classic' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    const compaction = events.find((event) => event.type === 'compaction');

    expect(code).toBe(0);
    expect(mainRequests).toHaveLength(2);
    expect(summaryRequests).toHaveLength(1);
    expect(compaction?.reason).toBe('context-overflow');
    // 重发既不带空内容的失败助手消息，也不带压掉的早期大段历史。
    const resent = JSON.stringify(mainRequests[1]);
    expect(resent).not.toContain('请求有误，请重试');
    expect(resent).not.toContain('第 0 轮');
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });

  it('第一次超长：压掉早期轮次后再重发，第二次成功', async () => {
    const history = largeHistory();
    const { sessionsDir, sessionId } = seedSession(history);
    const summaryRequests: Message[][] = [];
    const mainRequests: Message[][] = [];
    const streamFn: StreamFn = (_model, context) => {
      if (isSummaryRequest(context)) {
        summaryRequests.push(context.messages ?? []);
        return streamOf(assistantMessage([{ type: 'text', text: SUMMARY_TEXT }]));
      }
      mainRequests.push(context.messages ?? []);
      if (mainRequests.length === 1) return streamOf(overflowErrorMessage(), 'error');
      return streamOf(assistantMessage([{ type: 'text', text: '压缩后重发接着干完了' }]));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '接着干', session: sessionId, mode: 'classic' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    // 主请求发两次：第一次被上游驳回，压缩后重发一次；摘要请求也只发一次。
    expect(mainRequests).toHaveLength(2);
    expect(summaryRequests).toHaveLength(1);
    // 重发时不带那条只有报错的驳回消息，也不带被压掉的大段早期历史。
    const resent = JSON.stringify(mainRequests[mainRequests.length - 1]);
    expect(resent).not.toContain('prompt is too long');
    expect(resent).not.toContain('第 0 轮');
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    const compaction = events.find((event) => event.type === 'compaction');
    expect(compaction).toBeDefined();
    expect(compaction?.reason).toBe('context-overflow');
    // 没有把超长当成任务出错结束。
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });

  it('重发还超长：报第一次的原错误，同一轮只压一次、不反复压', async () => {
    const history = largeHistory();
    const { sessionsDir, sessionId } = seedSession(history);
    const summaryRequests: Message[][] = [];
    const mainRequests: Message[][] = [];
    const firstOverflow = overflowErrorMessage();
    const streamFn: StreamFn = (_model, context) => {
      if (isSummaryRequest(context)) {
        summaryRequests.push(context.messages ?? []);
        return streamOf(assistantMessage([{ type: 'text', text: SUMMARY_TEXT }]));
      }
      mainRequests.push(context.messages ?? []);
      return streamOf(overflowErrorMessage(String(firstOverflow.errorMessage)), 'error');
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '接着干', session: sessionId, mode: 'classic' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(1);
    // 压了一次（一次摘要）就没再压：重发又超长时直接报原错误结束，主请求只发两次。
    expect(summaryRequests).toHaveLength(1);
    expect(mainRequests).toHaveLength(2);
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    const compactions = events.filter((event) => event.type === 'compaction');
    expect(compactions).toHaveLength(1);
    expect(compactions[0]?.reason).toBe('context-overflow');
    const error = events.find(
      (event) => event.type === 'error' && event.reason === 'context-overflow',
    );
    // 报的是第一次上游给的原错误原文，不是被改写的。
    expect(String(error?.message)).toBe(firstOverflow.errorMessage);
  });
});

/** 造一条带服务端回报用量的助手消息：input + cacheRead + cacheWrite 就是那次请求的输入量。 */
function assistantReported(
  text: string,
  usage: { input?: number; cacheRead?: number; output?: number },
  stopReason: AssistantMessage['stopReason'] = 'stop',
): AssistantMessage {
  const message = assistantMessage([{ type: 'text', text }], stopReason);
  const input = usage.input ?? 0;
  const cacheRead = usage.cacheRead ?? 0;
  const output = usage.output ?? 0;
  message.usage = {
    ...message.usage,
    input,
    cacheRead,
    output,
    totalTokens: input + cacheRead + output,
  };
  return message;
}

/** 本地估算只有 4 万、服务端回报 19 万的历史：现场涨到 194176 时就是估算远小于回报。 */
function reportedHeavyHistory(): AgentMessage[] {
  return [
    {
      role: 'user',
      content: [{ type: 'text', text: `第一批：${'甲'.repeat(10000)}` }],
      timestamp: 1,
    },
    assistantMessage([{ type: 'text', text: `第一批完成。${'乙'.repeat(10000)}` }]),
    {
      role: 'user',
      content: [{ type: 'text', text: `第二批：${'丙'.repeat(10000)}` }],
      timestamp: 2,
    },
    assistantReported(`第二批完成。${'丁'.repeat(10000)}`, { input: 40000, cacheRead: 150000 }),
  ];
}

const compactionSettings = { contextWindow: 200000, reserveTokens: 36096, keepRecentTokens: 20000 };

describe('判断要压时同时看本地估算与服务端回报', () => {
  it('服务端回报远大于本地估算时也不再主动压，照原样发给上游', async () => {
    const history = reportedHeavyHistory();
    const estimated = estimateContextSize(history);
    // 只看估算：4 万出头，离旧阈值 163904 差得远（现场就是这么涨到 19.4 万的）。
    expect(estimated, `estimated=${estimated}`).toBeLessThan(100000);
    // 看回报：input 40000 + cacheRead 150000 = 190000，当年那版就是靠它过的阈值。
    const measured = measureContextSize(history);
    expect(measured.reported).toBe(190000);
    expect(measured.estimated).toBe(estimated);
    expect(measured.tokens).toBe(190000);

    const { sessionsDir, sessionId } = seedSession(history);
    const summaryRequests: Message[][] = [];
    const mainRequests: Message[][] = [];
    const streamFn: StreamFn = (_model, context) => {
      if (isSummaryRequest(context)) {
        summaryRequests.push(context.messages ?? []);
        return streamOf(assistantMessage([{ type: 'text', text: SUMMARY_TEXT }]));
      }
      mainRequests.push(context.messages ?? []);
      return streamOf(assistantMessage([{ type: 'text', text: '接着干完了' }]));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '接着干', session: sessionId, mode: 'classic' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    // 默认不压：回报 19 万也不主动压，整段历史原样丢给上游，由上游拦超长。
    expect(code).toBe(0);
    expect(summaryRequests).toHaveLength(0);
    expect(mainRequests).toHaveLength(1);
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.some((event) => event.type === 'compaction')).toBe(false);
  });

  it('压完下一轮不会拿压缩前的旧回报再压一次', async () => {
    const history = reportedHeavyHistory();
    const compactor = createCompactor({
      model: { contextWindow: 200000 } as unknown as Parameters<typeof createCompactor>[0]['model'],
      streamFn: (_model, context) => {
        if (isSummaryRequest(context)) {
          return streamOf(assistantMessage([{ type: 'text', text: SUMMARY_TEXT }]));
        }
        return streamOf(assistantMessage([{ type: 'text', text: '不该走到这里' }]));
      },
      settings: compactionSettings,
    });

    const first = await compactor.compact(history);
    expect(first).not.toBeNull();
    expect(first?.tokensReported).toBe(190000);

    // 下一轮：压缩结果继续往下走，末尾补一句用户新话（回复还没回来）。
    const next: AgentMessage[] = [
      ...(first?.messages ?? []),
      { role: 'user', content: [{ type: 'text', text: '接着干下一件事' }], timestamp: 99 },
    ];
    // 那条带 19 万旧用量的助手消息还在保留的尾部里：要是还认它，就会回到「每轮都压」。
    expect(JSON.stringify(next)).toContain('第二批完成');
    // 加上末尾那条新用户消息的估算，所以是下限断言。
    expect(measureContextSize(next, 0).reported).toBeGreaterThanOrEqual(190000);
    // 真正判断时不认它：只看压缩之后新增的内容。
    const measured = compactor.measure(next);
    expect(measured.reported).toBe(0);
    expect(measured.reportedAt).toBe(-1);
    expect(compactor.needsCompaction(next)).toBe(false);
    expect(await compactor.compact(next)).toBeNull();
  });

  it('length 加少量输出时自动续写，不把半截当收工', async () => {
    const history = largeHistory();
    const { sessionsDir, sessionId } = seedSession(history);
    let mainCalls = 0;
    const streamFn: StreamFn = (_model, context) => {
      if (isSummaryRequest(context)) {
        return streamOf(assistantMessage([{ type: 'text', text: SUMMARY_TEXT }]));
      }
      mainCalls += 1;
      if (mainCalls === 1) {
        // 现场：正文是半截思考，输出只有 418 token。
        return streamOf(
          assistantReported(
            '我先看看 compaction.ts 里判断要不要压的那段，然后',
            { output: 418 },
            'length',
          ),
        );
      }
      return streamOf(assistantMessage([{ type: 'text', text: '已完成，接着干完了' }]));
    };
    const lines: string[] = [];
    const code = await runCli(
      { task: '接着干', session: sessionId, mode: 'classic' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(mainCalls).toBe(2);
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    const reasons = events
      .filter((event) => event.type === 'compaction')
      .map((event) => event.reason);
    expect(reasons).toHaveLength(0);
    const final = events
      .filter((event) => event.type === 'message_end')
      .map((event) => event.message as AssistantMessage)
      .filter((message) => message.role === 'assistant')
      .at(-1);
    expect(JSON.stringify(final?.content)).toContain('我先看看');
    expect(JSON.stringify(final?.content)).toContain('已完成');
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });
});
