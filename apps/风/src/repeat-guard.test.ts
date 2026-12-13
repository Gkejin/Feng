// 复读守卫：工具签名循环与正文 50 字符滑窗的判据，以及命中阶梯和流式中断。
import { describe, expect, it } from 'vitest';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
} from '@earendil-works/pi-ai';
import type { StreamFn } from '@feng/agent-core';
import {
  assistantBody,
  createRepeatEscalation,
  detectContentLoop,
  detectToolLoop,
  describeHit,
  EMPTY_FINAL_NUDGE,
  isRepeatInterrupt,
  repeatOfMessage,
  REPEAT_INTERRUPT_MARK,
  ToolLoopTracker,
  withRepeatGuard,
  type RepeatHit,
} from './repeat-guard.ts';

const model = {
  api: 'anthropic-messages',
  provider: 'magpie',
  id: 'group/group',
} as unknown as Parameters<StreamFn>[0];

const emptyContext = { messages: [] } as unknown as Parameters<StreamFn>[1];

/** 真正反复刷的同一句话：长度超过 50 字符，且周期小于 250 字符。 */
const repeatedSentence =
  '确认第一轮输出没有新进展于是继续核对手头的文件内容和上一步留下的记录，逐项比对自己写下的判断，别在原地反复念同一句。';

/** A/B 两句交替刷：周期仍小于 250 字符，50 字符块会在 A 的起点反复出现。 */
const sentenceA =
  '第一步先核对上一步留下的文件内容和判断，再看下一项有没有真的新进展，不要反复写同一句话，也不要把已经核对过的结论再写一遍。';
const sentenceB =
  '第二步把改过的文件和测试输出并排比较，确认没有把正常清单当成复读，再决定是继续往下做还是停下来交回原因。';

/** 长公共前缀清单：前 50 字完全一样，后面每条都不同。 */
const sharedPrefix =
  '这是一个很长的公共前缀用来模拟共同开头的清单条目并且长度已经超过五十个字符保证滑动窗口能够命中，每一项后面的说明都各不相同。';
const uniqueNames = [
  '总览',
  '传输层',
  '会话建立',
  '提示轮次',
  '内容块',
  '工具调用',
  '权限',
  '文件系统',
  '终端',
  '读取文本',
  '写入文本',
  '创建终端',
  '终端输出',
  '会话更新',
  '取消会话',
  '加载会话',
];
const commonPrefixList = uniqueNames
  .map(
    (name, index) =>
      `${sharedPrefix}第 ${index + 1} 项指向${name}，这一条讲的是${name}这一块的约定。`,
  )
  .join('\n');

/** 正常长思考：一句一个意思，没有 10 次以上的同块重复。 */
const normalThinking = [
  '先看交接目录里的最终报告，确认它结尾到底写成了什么。',
  '报告结尾全是几个词来回念，一行一到两个词，没有一句在说文件改到哪了。',
  '再看源码里收尾的那段判断，模型没有调工具、没有正文时按什么走。',
  '空回复已经有重试，但那串复读词被写成了正文，所以还是算成了做完。',
  '办法是在流式输出时盯着最近一段思考和正文，用五十字符窗口找重复。',
  '命中之后追加一条用户消息提醒换做法，第二次命中才结束任务。',
  '阈值要能罩住现场那种循环，又不能把正常长思考判成复读。',
  '正常长思考里每句话都不一样，同一个五十字符块不会出现十次。',
  '所以要用块出现次数、平均间隔和 period 去重三条一起卡。',
  '窗口取五千字，检查间隔取五十个字，避免每个 delta 都重算一遍。',
  '工具调用会清空正文计数，工具签名另按周期检测。',
  '测试先喂复读正文，确认守卫给出 error 且原因里带复读。',
  '再喂正常长思考，确认它一路走到 done、没有被误判。',
  '最后跑一遍现有测试和类型检查，确认改动没被带坏。',
  '改完把结论写回交接目录，写清怎么判、阈值多少、测试结果原文。',
].join('\n');

function assistant(
  content: AssistantMessage['content'],
  overrides: Partial<AssistantMessage> = {},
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
    stopReason: 'stop',
    timestamp: Date.now(),
    ...overrides,
  };
}

/** 把一串思考增量按顺序推出去，最后给一条正常结束的回复。 */
function streamOfDeltas(
  deltas: string[],
  final: AssistantMessage = assistant([{ type: 'text', text: '完成' }]),
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  const partial = assistant([]);
  queueMicrotask(() => {
    stream.push({ type: 'start', partial });
    for (const delta of deltas) {
      stream.push({ type: 'thinking_delta', contentIndex: 0, delta, partial });
    }
    stream.push({ type: 'done', reason: 'stop', message: final });
  });
  return stream;
}

async function drain(stream: AssistantMessageEventStream): Promise<AssistantMessageEvent[]> {
  const events: AssistantMessageEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

describe('正文复读判据', () => {
  it('真正反复刷同一句话会命中', () => {
    const hit = detectContentLoop(`${repeatedSentence}\n`.repeat(12));
    expect(hit?.detection).toBe('正文复读');
    expect(hit?.count).toBeGreaterThanOrEqual(10);
    expect(hit?.sample).toHaveLength(50);
  });

  it('A 和 B 两句交替刷会命中', () => {
    const hit = detectContentLoop(`${sentenceA}\n${sentenceB}\n`.repeat(12));
    expect(hit?.detection).toBe('正文复读');
    expect(hit?.count).toBeGreaterThanOrEqual(10);
  });

  it('正文里只出现几次的「ts」短片段不命中', () => {
    expect(detectContentLoop('ts\n'.repeat(5))).toBeUndefined();
    expect(detectContentLoop('ts'.repeat(20))).toBeUndefined();
  });

  it('长公共前缀的链接清单按 period 去重放过', () => {
    expect(commonPrefixList.length).toBeGreaterThan(50 * 10);
    expect(detectContentLoop(commonPrefixList)).toBeUndefined();
  });

  it('编号列表不命中', () => {
    const numberedList = uniqueNames
      .map((name, index) => `${index + 1}. ${sharedPrefix}条目${name}说明各不相同。`)
      .join('\n');
    expect(detectContentLoop(numberedList)).toBeUndefined();
  });

  it('表格不命中', () => {
    const rows = ['| 项目 | 说明 |', '| --- | --- |'];
    rows.push(...uniqueNames.map((name) => `| ${name} | ${sharedPrefix}这一行讲的是${name} |`));
    expect(detectContentLoop(rows.join('\n'))).toBeUndefined();
  });

  it('代码块里的重复行不命中', () => {
    const code = ['```ts', ...uniqueNames.map(() => sharedPrefix), '```'].join('\n');
    expect(detectContentLoop(code)).toBeUndefined();
  });

  it('正常长思考不误判', () => {
    expect(detectContentLoop(normalThinking)).toBeUndefined();
    expect(detectContentLoop(normalThinking.repeat(2))).toBeUndefined();
  });
});

describe('工具调用签名循环', () => {
  it('同一工具同样参数连调 5 次命中，键顺序不同也算同一签名', () => {
    const tracker = new ToolLoopTracker();
    let hit: RepeatHit | undefined;
    for (let index = 0; index < 5; index += 1) {
      hit = tracker.record(
        'read_file',
        index % 2 === 0 ? { path: '/tmp/a', offset: 0 } : { offset: 0, path: '/tmp/a' },
      );
    }
    expect(hit?.detection).toBe('工具循环');
    expect(hit?.count).toBe(5);
    expect(hit?.period).toBe(1);
    expect(hit?.sample).toBe('read_file');
  });

  it('同一工具不同参数连调 10 次不能命中', () => {
    const tracker = new ToolLoopTracker();
    for (let index = 0; index < 10; index += 1) {
      expect(tracker.record('read_file', { path: `/tmp/${index}` })).toBeUndefined();
    }
  });

  it('A/B 两个签名交替 5 轮也命中', () => {
    const history = Array.from({ length: 10 }, (_, index) => ({
      name: index % 2 === 0 ? 'read_file' : 'write_file',
      signature: index % 2 === 0 ? 'aaaa' : 'bbbb',
    }));
    const hit = detectToolLoop(history);
    expect(hit?.detection).toBe('工具循环');
    expect(hit?.count).toBe(5);
    expect(hit?.period).toBe(2);
  });

  it('4 次相同调用还不能命中', () => {
    const tracker = new ToolLoopTracker();
    for (let index = 0; index < 4; index += 1) {
      expect(tracker.record('read_file', { path: '/tmp/a' })).toBeUndefined();
    }
  });
});

describe('命中阶梯', () => {
  it('第一次继续、第二次结束', () => {
    const escalation = createRepeatEscalation();
    const hit = detectContentLoop(`${repeatedSentence}\n`.repeat(12))!;
    expect(escalation.handle(hit)).toEqual({ hitNumber: 1, action: 'continue' });
    expect(escalation.handle(hit)).toEqual({ hitNumber: 2, action: 'stop' });
  });

  it('空回复与只思考的催促文案是同一句，且最多追加 2 次', () => {
    expect(EMPTY_FINAL_NUDGE).toBe('请给出最终答复，或者立即调用工具');
  });
});

describe('收尾复核', () => {
  it('把思考和正文拼起来检查长句复读', () => {
    const message = assistant([
      { type: 'thinking', thinking: `${sentenceA}\n`.repeat(12) },
      { type: 'text', text: `${sentenceB}\n`.repeat(12) },
    ]);
    expect(assistantBody(message)).toContain(sentenceA);
    expect(repeatOfMessage(message)).toBeDefined();
  });
});

describe('流式中断', () => {
  it('正文复读流被打断，交出的回复带复读原因', async () => {
    const hits: RepeatHit[] = [];
    const guarded = withRepeatGuard(
      () => streamOfDeltas(Array.from({ length: 12 }, () => `${repeatedSentence}\n`)),
      { onRepeat: (hit) => hits.push(hit) },
    );

    const stream = await guarded(model, emptyContext, {});
    const events = await drain(stream);
    const result = await stream.result();

    expect(hits).toHaveLength(1);
    expect(events.at(-1)?.type).toBe('error');
    expect(result.stopReason).toBe('error');
    expect(result.errorMessage?.startsWith(REPEAT_INTERRUPT_MARK)).toBe(true);
    expect(isRepeatInterrupt(result)).toBe(true);
    expect(result.content).toHaveLength(0);
  });

  it('正常长思考一路走完，不被误判', async () => {
    const hits: RepeatHit[] = [];
    const final = assistant([{ type: 'text', text: '完成' }]);
    const deltas = normalThinking.split('\n').map((line) => `${line}\n`);
    const guarded = withRepeatGuard(() => streamOfDeltas(deltas, final), {
      onRepeat: (hit) => hits.push(hit),
    });

    const stream = await guarded(model, emptyContext, {});
    const events = await drain(stream);
    const result = await stream.result();

    expect(hits).toHaveLength(0);
    expect(events.at(-1)?.type).toBe('done');
    expect(result.content).toEqual([{ type: 'text', text: '完成' }]);
    expect(isRepeatInterrupt(result)).toBe(false);
  });

  it('长公共前缀清单一路走完，不中断', async () => {
    const hits: RepeatHit[] = [];
    const final = assistant([{ type: 'text', text: '清单列全了' }]);
    const deltas = commonPrefixList.split('\n').map((line) => `${line}\n`);
    const guarded = withRepeatGuard(() => streamOfDeltas(deltas, final), {
      onRepeat: (hit) => hits.push(hit),
    });

    const stream = await guarded(model, emptyContext, {});
    const events = await drain(stream);
    const result = await stream.result();

    expect(hits).toHaveLength(0);
    expect(events.at(-1)?.type).toBe('done');
    expect(isRepeatInterrupt(result)).toBe(false);
  });
});

describe('命中原因与只报警挂起', () => {
  it('detectToolLoop 的 reason 带工具名与重复轮数', () => {
    const tracker = new ToolLoopTracker();
    let hit: RepeatHit | undefined;
    for (let index = 0; index < 5; index += 1)
      hit = tracker.record('read_file', { path: '/tmp/a' });
    expect(hit?.reason).toContain('read_file');
    expect(hit?.reason).toContain('5 轮');
    expect(hit?.reason).toContain('周期 1');
  });

  it('detectContentLoop 的 reason 带复读片段摘要与次数', () => {
    const hit = detectContentLoop(`${repeatedSentence}\n`.repeat(12))!;
    expect(hit.reason).toContain('正文片段');
    expect(hit.reason).toContain(hit.sample.slice(0, 20));
    expect(hit.reason).toContain(`${hit.count} 次`);
    expect(describeHit(hit)).toContain(hit.reason);
  });

  it('createRepeatEscalation 默认第二次 stop，alert_only 第二次返回 alert', () => {
    const hit = detectContentLoop(`${repeatedSentence}\n`.repeat(12))!;
    const normal = createRepeatEscalation();
    expect(normal.handle(hit)).toEqual({ hitNumber: 1, action: 'continue' });
    expect(normal.handle(hit)).toEqual({ hitNumber: 2, action: 'stop' });

    const alertOnly = createRepeatEscalation('alert_only');
    expect(alertOnly.handle(hit)).toEqual({ hitNumber: 1, action: 'continue' });
    const decision = alertOnly.handle(hit);
    expect(decision).toEqual({ hitNumber: 2, action: 'alert' });
  });

  it('onRepeat 回调拿到带 reason 的命中', async () => {
    const hits: RepeatHit[] = [];
    const guarded = withRepeatGuard(
      () => streamOfDeltas(Array.from({ length: 12 }, () => `${repeatedSentence}\n`)),
      { onRepeat: (hit) => hits.push(hit) },
    );
    const stream = await guarded(model, emptyContext, {});
    await drain(stream);
    expect(hits).toHaveLength(1);
    expect(hits[0].reason).toContain(hits[0].sample.slice(0, 20));
    expect(hits[0].reason).toContain(`${hits[0].count} 次`);
  });

  it('alert_only 模式不推 error 强停，只上报后正常收尾，且一条流只报一次', async () => {
    const hits: RepeatHit[] = [];
    const deltas = Array.from({ length: 30 }, () => `${repeatedSentence}\n`);
    const final = assistant([{ type: 'text', text: '已完成' }]);
    const guarded = withRepeatGuard(() => streamOfDeltas(deltas, final), {
      onRepeat: (hit) => hits.push(hit),
      stopMode: 'alert_only',
    });
    const stream = await guarded(model, emptyContext, {});
    const events = await drain(stream);
    const result = await stream.result();

    expect(hits).toHaveLength(1);
    expect(hits[0].reason?.length ?? 0).toBeGreaterThan(0);
    expect(events.at(-1)?.type).toBe('done');
    expect(result.stopReason).toBe('stop');
    expect(isRepeatInterrupt(result)).toBe(false);
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });
});
