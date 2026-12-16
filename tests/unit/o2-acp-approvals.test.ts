import { afterEach, describe, expect, it, vi } from 'vitest';
import { QUESTION_SKIPPED_REASON } from '@feng/contracts';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';
import { createApprovalState, enqueueCard } from '../../plugins/approvals/state.mjs';
import type { AcpDriverContext, AcpDriverResources } from '../../plugins/acp-driver/driver.mjs';

/** O2：权限请求接进审批队列、会话各自排队、停止立刻生效。全部用内存里的假成员，不起进程。 */

interface Frame {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
}

interface Emitted {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

type PromptScript = (agent: AgentTools, params: Record<string, unknown>) => Promise<string>;

interface AgentTools {
  request(method: string, params: Record<string, unknown>): Promise<Frame>;
  update(sessionId: string, update: Record<string, unknown>): void;
}

const ALLOW_REJECT = [
  { optionId: 'ok-once', name: '允许', kind: 'allow_once' },
  { optionId: 'ok-always', name: '总是允许', kind: 'allow_always' },
  { optionId: 'no-once', name: '不允许', kind: 'reject_once' },
];

const DELETE_CALL = {
  toolCallId: 'call-1',
  title: '删除旧的构建目录',
  kind: 'delete',
  status: 'pending',
  rawInput: { command: 'rm -rf build', description: '清掉旧产物' },
  locations: [{ path: 'C:\\work\\copy\\build' }],
};

function createHarness(
  agentSessionId = (requested: string | undefined) => requested ?? 'agent-1',
  driverOptions: { questionSkipSeconds?: () => unknown } = {},
) {
  const emitted: Emitted[] = [];
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const fromDriver: Frame[] = [];
  const scripts: PromptScript[] = [];
  let spawns = 0;
  let newSessions = 0;
  /** 每个拉起的假成员一个「进程退出」开关：触发它 stdout 的 close。 */
  const exits: (() => void)[] = [];

  const ctx: AcpDriverContext = {
    emit(type, payload) {
      emitted.push({ type, payload });
      for (const listener of [...(listeners.get(type) ?? [])]) {
        listener(payload);
      }
    },
    on(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
      return {
        dispose: () => {
          set.delete(listener);
        },
      };
    },
  };

  function makeJob() {
    const stdoutListeners = new Set<(chunk: unknown) => void>();
    const closeListeners = new Set<(chunk: unknown) => void>();
    exits.push(() => {
      for (const listener of closeListeners) {
        listener(undefined);
      }
    });
    const waiting = new Map<number, (frame: Frame) => void>();
    let nextAgentId = 1000;
    let requestedId: string | undefined;
    const send = (message: Record<string, unknown>): void => {
      for (const listener of stdoutListeners) {
        listener(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
      }
    };
    const tools: AgentTools = {
      request(method, params) {
        const id = nextAgentId++;
        return new Promise((resolve) => {
          waiting.set(id, resolve);
          send({ id, method, params });
        });
      },
      update(sessionId, update) {
        send({ method: 'session/update', params: { sessionId, update } });
      },
    };
    const handle = (frame: Frame): void => {
      if (typeof frame.id === 'number' && frame.method === undefined) {
        waiting.get(frame.id)?.(frame);
        waiting.delete(frame.id);
        return;
      }
      if (typeof frame.id !== 'number' || frame.method === undefined) {
        return;
      }
      const id = frame.id;
      if (frame.method === 'initialize') {
        send({ id, result: { protocolVersion: 1 } });
      } else if (frame.method === 'session/load' || frame.method === 'session/resume') {
        const requested = frame.params?.['sessionId'];
        requestedId = typeof requested === 'string' ? requested : '';
        send({ id, error: { code: -32601, message: '续不上' } });
      } else if (frame.method === 'session/new') {
        newSessions += 1;
        send({ id, result: { sessionId: agentSessionId(requestedId) } });
      } else if (frame.method === 'session/prompt') {
        const script = scripts.shift() ?? (() => Promise.resolve('end_turn'));
        void script(tools, frame.params ?? {}).then((stopReason) => {
          send({ id, result: { stopReason } });
        });
      } else {
        send({ id, result: {} });
      }
    };
    return {
      stdin: {
        write(text: string): boolean {
          const frame = JSON.parse(text) as Frame;
          fromDriver.push(frame);
          queueMicrotask(() => handle(frame));
          return true;
        },
      },
      stdout: {
        setEncoding(): void {
          // 字符串分片不用转码。
        },
        on(event: string, listener: (chunk: unknown) => void): void {
          if (event === 'data') {
            stdoutListeners.add(listener);
          } else if (event === 'close') {
            closeListeners.add(listener);
          }
        },
      },
      dispose: () => Promise.resolve(),
      killParent: () => undefined,
    };
  }

  const resources: AcpDriverResources = {
    job: {
      spawn: () => {
        spawns += 1;
        return Promise.resolve(makeJob());
      },
    },
  };
  const driver = createAcpDriver(ctx, resources, {
    cwd: 'C:\\work\\copy',
    resolveMember: (memberId: string) => ({
      label: memberId === 'claude' ? 'Claude Code' : memberId,
    }),
    ...driverOptions,
  });
  driver.apply();
  return {
    emitted,
    fromDriver,
    driver,
    script(next: PromptScript): void {
      scripts.push(next);
    },
    command(payload: Record<string, unknown>): void {
      ctx.emit('acp/command', {
        type: 'acp/command',
        pluginId: 'dispatch',
        targetPluginId: 'acp-driver',
        ...payload,
      });
    },
    decide(
      approvalId: string,
      allowed: boolean,
      reason?: string,
      extra: Record<string, unknown> = {},
    ): void {
      ctx.emit('approvals/decision', {
        type: 'approvals/decision',
        pluginId: 'approvals',
        approvalId,
        allowed,
        ...(reason === undefined ? {} : { reason }),
        ...extra,
      });
    },
    /** 最近拉起的那个假成员进程自己退了。 */
    exitMember(): void {
      exits.at(-1)?.();
    },
    counts: () => ({ spawns, newSessions }),
  };
}

async function until(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`等不到：${label}`);
}

function enqueued(emitted: readonly Emitted[]): Record<string, unknown>[] {
  return emitted
    .filter((event) => event.type === 'approvals/command' && event.payload['op'] === 'enqueue')
    .map((event) => event.payload['card'] as Record<string, unknown>);
}

function permissionAnswers(frames: readonly Frame[]): Record<string, unknown>[] {
  return frames
    .flatMap((frame) => (frame.method === undefined && frame.result ? [frame.result] : []))
    .filter((result) => 'outcome' in result);
}

function attentions(emitted: readonly Emitted[], reason: string): Emitted[] {
  return emitted.filter(
    (event) => event.type === 'member/attention' && event.payload['reason'] === reason,
  );
}

function askToDelete(results: Frame[], options = ALLOW_REJECT): PromptScript {
  return async (agent, params) => {
    const sessionId = String(params['sessionId']);
    agent.update(sessionId, { sessionUpdate: 'tool_call', ...DELETE_CALL });
    results.push(
      await agent.request('session/request_permission', {
        sessionId,
        toolCall: DELETE_CALL,
        options,
      }),
    );
    return 'end_turn';
  };
}

describe('O2 危险动作先停下，批了或拒了交回成员', () => {
  it('权限请求进审批队列，卡片五样齐全；批准后按「这一次允许」答复成员', async () => {
    const harness = createHarness();
    const results: Frame[] = [];
    harness.script(askToDelete(results));
    harness.command({
      op: 'prompt',
      memberId: 'claude',
      sessionId: 'conv-1~claude',
      conversationId: 'conv-1',
      text: '清一下构建目录',
    });
    await until(() => enqueued(harness.emitted).length === 1, '卡片进队');
    const card = enqueued(harness.emitted)[0] ?? {};
    expect(card).toMatchObject({
      command: 'rm -rf build',
      paths: ['C:\\work\\copy\\build'],
      workCopy: 'C:\\work\\copy',
      reversible: false,
      category: 'delete',
      memberId: 'claude',
      conversationId: 'conv-1',
      toolCallId: 'call-1',
      toolKind: 'delete',
      merge: false,
    });
    expect(String(card['why'])).toContain('Claude Code要删除');
    expect(String(card['ifNot'])).not.toBe('');
    expect(String(card['alternative'])).not.toBe('');
    expect(attentions(harness.emitted, 'waiting_approval')).toHaveLength(1);
    expect(permissionAnswers(harness.fromDriver)).toHaveLength(0);
    expect(attentions(harness.emitted, 'completed')).toHaveLength(0);

    harness.decide(String(card['approvalId']), true);
    await until(() => attentions(harness.emitted, 'completed').length === 1, '这一轮完成');
    expect(results[0]?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'ok-once' } });
    const projected = harness.emitted
      .filter((event) => event.type === 'member/update' && event.payload['kind'] === 'tool_call')
      .map((event) => JSON.parse(String(event.payload['text'])) as Record<string, unknown>);
    expect(projected.map((update) => update['approval'])).toEqual([
      undefined,
      'pending',
      'approved',
    ]);
    expect(
      harness.emitted
        .filter((event) => event.type === 'member/update')
        .every((event) => event.payload['conversationId'] === 'conv-1'),
    ).toBe(true);
  });

  it('拒绝按「这一次不允许」答复；成员没给拒绝选项就答取消', async () => {
    const harness = createHarness();
    const first: Frame[] = [];
    const second: Frame[] = [];
    harness.script(askToDelete(first));
    harness.script(
      askToDelete(second, [{ optionId: 'only-ok', name: '允许', kind: 'allow_once' }]),
    );
    harness.command({ op: 'prompt', sessionId: 's-reject', text: '第一轮' });
    await until(() => enqueued(harness.emitted).length === 1, '第一张卡');
    harness.decide(String(enqueued(harness.emitted)[0]?.['approvalId']), false, '先别删');
    await until(() => first.length === 1, '第一轮答复');
    expect(first[0]?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'no-once' } });

    harness.command({ op: 'prompt', sessionId: 's-reject', text: '第二轮' });
    await until(() => enqueued(harness.emitted).length === 2, '第二张卡');
    harness.decide(String(enqueued(harness.emitted)[1]?.['approvalId']), false);
    await until(() => second.length === 1, '第二轮答复');
    expect(second[0]?.result).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it('停止立刻生效：不等这一轮，挂着的请求答取消、卡片撤回', async () => {
    const harness = createHarness();
    const results: Frame[] = [];
    harness.script(askToDelete(results));
    harness.command({ op: 'prompt', sessionId: 's-stop', text: '删' });
    await until(() => enqueued(harness.emitted).length === 1, '卡片进队');
    const approvalId = String(enqueued(harness.emitted)[0]?.['approvalId']);
    harness.command({ op: 'cancel', sessionId: 's-stop' });
    await until(() => results.length === 1, '请求被结清');
    expect(results[0]?.result).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(harness.fromDriver.some((frame) => frame.method === 'session/cancel')).toBe(true);
    const withdrawn = harness.emitted.filter(
      (event) => event.type === 'approvals/command' && event.payload['op'] === 'withdraw',
    );
    expect(withdrawn.map((event) => event.payload['approvalId'])).toEqual([approvalId]);
    // 2423b68 有意新增：带旧会话号续不上时先提醒一句，再发停止提醒；两句原因不同，都要留。
    expect(attentions(harness.emitted, 'aborted').map((event) => event.payload['title'])).toEqual([
      '成员会话续不上，已新建会话',
      '成员已停下',
    ]);
    // 迟到的决定找不到在等的请求，什么都不发。
    harness.decide(approvalId, true);
    expect(permissionAnswers(harness.fromDriver)).toHaveLength(1);
  });

  it('成员这一轮自己结束了，没答的请求撤回，不留待批卡', async () => {
    const harness = createHarness();
    harness.script(async (agent, params) => {
      void agent.request('session/request_permission', {
        sessionId: String(params['sessionId']),
        toolCall: DELETE_CALL,
        options: ALLOW_REJECT,
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      return 'end_turn';
    });
    harness.command({ op: 'prompt', sessionId: 's-gone', text: '删' });
    await until(() => attentions(harness.emitted, 'completed').length === 1, '这一轮完成');
    const withdrawn = harness.emitted.filter(
      (event) => event.type === 'approvals/command' && event.payload['op'] === 'withdraw',
    );
    expect(withdrawn).toHaveLength(1);
  });

  it('不同会话互不等待：甲停下等批准时，乙照样跑完', async () => {
    const harness = createHarness();
    const results: Frame[] = [];
    harness.script(askToDelete(results));
    harness.command({ op: 'prompt', sessionId: 'conv~a', memberId: 'a', text: '甲' });
    await until(() => enqueued(harness.emitted).length === 1, '甲停下');
    harness.command({ op: 'prompt', sessionId: 'conv~b', memberId: 'b', text: '乙' });
    await until(
      () =>
        attentions(harness.emitted, 'completed').some(
          (event) => event.payload['sessionId'] === 'conv~b',
        ),
      '乙完成',
    );
    expect(results).toHaveLength(0);
  });

  it('成员另给会话号时，调用方的编号照样找得到同一条会话，不重开进程', async () => {
    const harness = createHarness(() => 'agent-uuid');
    harness.command({ op: 'prompt', sessionId: 'conv-2~claude', memberId: 'claude', text: '一' });
    await until(() => attentions(harness.emitted, 'completed').length === 1, '第一轮');
    harness.command({ op: 'prompt', sessionId: 'conv-2~claude', memberId: 'claude', text: '二' });
    await until(() => attentions(harness.emitted, 'completed').length === 2, '第二轮');
    expect(harness.counts()).toEqual({ spawns: 1, newSessions: 1 });
    const prompts = harness.fromDriver.filter((frame) => frame.method === 'session/prompt');
    expect(prompts.map((frame) => frame.params?.['sessionId'])).toEqual([
      'agent-uuid',
      'agent-uuid',
    ]);
    expect(
      attentions(harness.emitted, 'completed').map((event) => event.payload['sessionId']),
    ).toEqual(['conv-2~claude', 'conv-2~claude']);
  });

  it('只有正常说完才报完成：回复到长度上限报「没说完」', async () => {
    const harness = createHarness();
    harness.script(() => Promise.resolve('max_tokens'));
    harness.command({ op: 'prompt', sessionId: 's-long', text: '写长文' });
    // 带会话号按 v1 假成员的双失败路径启动时，2423b68 会先广播一句「续不上，已新建会话」。
    await until(() => attentions(harness.emitted, 'aborted').length === 2, '停在半截');
    expect(attentions(harness.emitted, 'completed')).toHaveLength(0);
    expect(attentions(harness.emitted, 'aborted')[1]?.payload['title']).toBe('成员没说完');
  });

  it('卸载时卡片撤回，之后的决定不再答复成员', async () => {
    const harness = createHarness();
    const results: Frame[] = [];
    harness.script(askToDelete(results));
    harness.command({ op: 'prompt', sessionId: 's-off', text: '删' });
    await until(() => enqueued(harness.emitted).length === 1, '卡片进队');
    const approvalId = String(enqueued(harness.emitted)[0]?.['approvalId']);
    await harness.driver.dispose();
    const withdrawn = harness.emitted.filter(
      (event) => event.type === 'approvals/command' && event.payload['op'] === 'withdraw',
    );
    expect(withdrawn.map((event) => event.payload['approvalId'])).toEqual([approvalId]);
    harness.decide(approvalId, true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(permissionAnswers(harness.fromDriver)).toHaveLength(0);
    // 2423b68 有意新增的续接提醒：卸载只撤回卡片、不再答复成员，不撤销启动时已经发出的那句。
    expect(attentions(harness.emitted, 'aborted').map((event) => event.payload['title'])).toEqual([
      '成员会话续不上，已新建会话',
    ]);
  });
});

/** 驱动画进执行条的工具调用更新，按 toolCallId 收。 */
function stepUpdates(emitted: readonly Emitted[], toolCallId: string): Record<string, unknown>[] {
  return emitted
    .filter((event) => event.type === 'member/update' && event.payload['kind'] === 'tool_call')
    .map((event) => JSON.parse(String(event.payload['text'])) as Record<string, unknown>)
    .filter((update) => update['toolCallId'] === toolCallId);
}

function approvalOps(emitted: readonly Emitted[], op: string): Record<string, unknown>[] {
  return emitted
    .filter((event) => event.type === 'approvals/command' && event.payload['op'] === op)
    .map((event) => event.payload);
}

function logs(emitted: readonly Emitted[]): Record<string, unknown>[] {
  return emitted.filter((event) => event.type === 'plugin/log').map((event) => event.payload);
}

const QUESTION_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    mode: { type: 'string', default: 'fast' },
    note: { type: 'string' },
  },
};

function askQuestion(results: Frame[]): PromptScript {
  return async (agent, params) => {
    results.push(
      await agent.request('elicitation/create', {
        sessionId: String(params['sessionId']),
        message: '要不要接着跑全部测试？',
        requestedSchema: QUESTION_SCHEMA,
      }),
    );
    return 'end_turn';
  };
}

describe('O3 成员问你、进程退出、认不出的编号、自动放行', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('成员问你：不再替你答，进审批；同意按表单回 accept，执行条那一步标「同意」并收尾', async () => {
    const harness = createHarness();
    const results: Frame[] = [];
    harness.script(askQuestion(results));
    harness.command({ op: 'prompt', memberId: 'claude', sessionId: 'c3~claude', text: '跑' });
    await until(() => enqueued(harness.emitted).length === 1, '问题进队');
    const card = enqueued(harness.emitted)[0] ?? {};
    expect(card).toMatchObject({
      category: 'question',
      command: '要不要接着跑全部测试？',
      title: '要不要接着跑全部测试？',
      toolKind: 'question',
      reversible: false,
      paths: [],
      workCopy: 'C:\\work\\copy',
      merge: false,
    });
    expect(String(card['why'])).toBe('Claude Code问你：要不要接着跑全部测试？');
    expect(attentions(harness.emitted, 'waiting_answer')).toHaveLength(1);
    // 不限时、不替你答：没定之前成员一直等着。
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(results).toHaveLength(0);

    harness.decide(String(card['approvalId']), true);
    await until(() => results.length === 1, '成员收到答复');
    expect(results[0]?.result).toEqual({ action: 'accept', content: { ok: true, mode: 'fast' } });
    const steps = stepUpdates(harness.emitted, String(card['toolCallId']));
    expect(steps.map((step) => step['approval'])).toEqual(['pending', 'approved']);
    expect(steps.at(-1)?.['status']).toBe('completed');
  });

  it('设了静默跳过：到点没人答回成员「取消」，卡记已失效并写明按设置跳过；答过的不再动', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const harness = createHarness(undefined, { questionSkipSeconds: () => 60 });
    const results: Frame[] = [];
    harness.script(askQuestion(results));
    harness.command({ op: 'prompt', memberId: 'claude', sessionId: 's-skip', text: '跑' });
    await until(() => enqueued(harness.emitted).length === 1, '问题进队');
    const card = enqueued(harness.emitted)[0] ?? {};
    await vi.advanceTimersByTimeAsync(59_000);
    expect(results).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_000);
    await until(() => results.length === 1, '成员收到跳过');
    expect(results[0]?.result).toEqual({ action: 'cancel' });
    const expire = harness.emitted.find(
      (event) => event.type === 'approvals/command' && event.payload['op'] === 'expire',
    );
    expect(expire?.payload).toMatchObject({
      approvalId: card['approvalId'],
      reason: QUESTION_SKIPPED_REASON,
    });
    const steps = stepUpdates(harness.emitted, String(card['toolCallId']));
    expect(steps.map((step) => step['approval'])).toEqual(['pending', 'expired']);
    // 跳过之后再点同意：卡已经不在等了，成员不会再收到第二个答复。
    harness.decide(String(card['approvalId']), true);
    await vi.advanceTimersByTimeAsync(10);
    expect(results).toHaveLength(1);
  });

  it('没设静默跳过（0）：问答卡一直等，不会到点自己跳', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const harness = createHarness(undefined, { questionSkipSeconds: () => 0 });
    const results: Frame[] = [];
    harness.script(askQuestion(results));
    harness.command({ op: 'prompt', memberId: 'claude', sessionId: 's-wait', text: '跑' });
    await until(() => enqueued(harness.emitted).length === 1, '问题进队');
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(results).toHaveLength(0);
    const card = enqueued(harness.emitted)[0] ?? {};
    harness.decide(String(card['approvalId']), true);
    await until(() => results.length === 1, '成员收到答复');
    expect(results[0]?.result?.['action']).toBe('accept');
  });

  it('签条上能照表单填：卡上带着几栏；你填的核过照交，核不过照旧交默认值', async () => {
    const harness = createHarness();
    const results: Frame[] = [];
    harness.script(askQuestion(results));
    harness.command({ op: 'prompt', sessionId: 's-answer', text: '跑' });
    await until(() => enqueued(harness.emitted).length === 1, '问题进队');
    const card = enqueued(harness.emitted)[0] ?? {};
    expect(card['questionFields']).toEqual([
      { name: 'ok', title: 'ok', required: false, kind: 'boolean' },
      { name: 'mode', title: 'mode', required: false, kind: 'text', defaultValue: 'fast' },
      { name: 'note', title: 'note', required: false, kind: 'text' },
    ]);
    harness.decide(String(card['approvalId']), true, undefined, {
      answers: { ok: false, mode: '慢一点', note: ' 只跑改到的 ' },
    });
    await until(() => results.length === 1, '成员收到答复');
    expect(results[0]?.result).toEqual({
      action: 'accept',
      content: { ok: false, mode: '慢一点', note: '只跑改到的' },
    });

    const again = createHarness();
    const second: Frame[] = [];
    again.script(askQuestion(second));
    again.command({ op: 'prompt', sessionId: 's-bad-answer', text: '跑' });
    await until(() => enqueued(again.emitted).length === 1, '问题进队');
    const next = enqueued(again.emitted)[0] ?? {};
    again.decide(String(next['approvalId']), true, undefined, { answers: { ok: '是' } });
    await until(() => second.length === 1, '成员收到答复');
    expect(second[0]?.result).toEqual({ action: 'accept', content: { ok: true, mode: 'fast' } });
  });

  it('不同意回 decline，那一步标「没同意」', async () => {
    const harness = createHarness();
    const results: Frame[] = [];
    harness.script(askQuestion(results));
    harness.command({ op: 'prompt', sessionId: 's-decline', text: '跑' });
    await until(() => enqueued(harness.emitted).length === 1, '问题进队');
    const card = enqueued(harness.emitted)[0] ?? {};
    harness.decide(String(card['approvalId']), false, '只跑改到的那几个');
    await until(() => results.length === 1, '成员收到答复');
    expect(results[0]?.result).toEqual({ action: 'decline' });
    expect(stepUpdates(harness.emitted, String(card['toolCallId'])).at(-1)?.['approval']).toBe(
      'rejected',
    );
  });

  it('成员进程自己退了：挂着的卡标成已失效（expire），不是撤回；之后的决定不再答复', async () => {
    const harness = createHarness();
    harness.script(async (agent, params) => {
      void agent.request('session/request_permission', {
        sessionId: String(params['sessionId']),
        toolCall: DELETE_CALL,
        options: ALLOW_REJECT,
      });
      await new Promise(() => undefined);
      return 'end_turn';
    });
    harness.command({ op: 'prompt', sessionId: 's-exit', text: '删' });
    await until(() => enqueued(harness.emitted).length === 1, '卡片进队');
    const approvalId = String(enqueued(harness.emitted)[0]?.['approvalId']);

    harness.exitMember();
    await until(() => approvalOps(harness.emitted, 'expire').length === 1, '卡片失效');
    expect(approvalOps(harness.emitted, 'expire')[0]).toMatchObject({
      approvalId,
      sessionId: 's-exit',
    });
    expect(approvalOps(harness.emitted, 'withdraw')).toHaveLength(0);
    expect(stepUpdates(harness.emitted, 'call-1').at(-1)?.['approval']).toBe('expired');
    expect(logs(harness.emitted)).toEqual([
      expect.objectContaining({ pluginId: 'acp-driver', level: 'warn' }),
    ]);

    harness.decide(approvalId, true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(permissionAnswers(harness.fromDriver)).toHaveLength(0);
  });

  it('成员进程退出后再发一句：调用方拿到失败，不往死掉的进程写话，也不再弹报错', async () => {
    const harness = createHarness();
    harness.command({ op: 'prompt', sessionId: 's-dead', text: '第一句' });
    await until(() => attentions(harness.emitted, 'completed').length === 1, '第一轮完成');
    const promptsBefore = harness.fromDriver.filter(
      (frame) => frame.method === 'session/prompt',
    ).length;
    const spawnsBefore = harness.counts().spawns;

    harness.exitMember();
    // 失效会话是常态（成员每轮重连都会撞上）：调用方照常拿到失败，但不再每轮弹「ACP 命令失败」。
    await expect(
      harness.driver.handle({ op: 'prompt', sessionId: 's-dead', text: '第二句' }),
    ).rejects.toThrow(/已失效/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(harness.counts().spawns).toBe(spawnsBefore);
    expect(harness.fromDriver.filter((frame) => frame.method === 'session/prompt')).toHaveLength(
      promptsBefore,
    );
    // 2423b68 有意新增：空闲退出也标已关，会话号再发话会失败；此时不能往死进程写话或弹「ACP 命令失败」，
    // 但「成员已退出」这句是新加的退出提醒，和启动时的续接提醒各说一件事。
    expect(attentions(harness.emitted, 'aborted').map((event) => event.payload['title'])).toEqual([
      '成员会话续不上，已新建会话',
      '成员已退出',
    ]);
  });

  it('自己关的会话不算进程退出：关会话时挂着的卡照旧撤回', async () => {
    const harness = createHarness();
    harness.script(askToDelete([]));
    harness.command({ op: 'prompt', sessionId: 's-close', text: '删' });
    await until(() => enqueued(harness.emitted).length === 1, '卡片进队');
    harness.command({ op: 'close', sessionId: 's-close' });
    await until(() => approvalOps(harness.emitted, 'withdraw').length === 1, '卡片撤回');
    harness.exitMember();
    expect(approvalOps(harness.emitted, 'expire')).toHaveLength(0);
  });

  it('close 带了认不出的会话号：当前会话不动，只记一条日志', async () => {
    const harness = createHarness();
    harness.command({ op: 'prompt', sessionId: 's-keep', text: '一' });
    await until(() => attentions(harness.emitted, 'completed').length === 1, '第一轮');
    harness.command({ op: 'close', sessionId: 'no-such-session' });
    await until(() => logs(harness.emitted).length === 1, '记日志');
    expect(logs(harness.emitted)[0]).toMatchObject({ pluginId: 'acp-driver', level: 'warn' });
    expect(String(logs(harness.emitted)[0]?.['message'])).toContain('no-such-session');
    const closed = harness.emitted.filter(
      (event) => event.type === 'acp/state' && event.payload['status'] === 'closed',
    );
    expect(closed).toHaveLength(0);

    harness.command({ op: 'prompt', sessionId: 's-keep', text: '二' });
    await until(() => attentions(harness.emitted, 'completed').length === 2, '第二轮');
    expect(harness.counts().spawns).toBe(1);
  });

  it('规则自动放行的决定照样答复成员，那一步标「自动放行」', async () => {
    const harness = createHarness();
    const results: Frame[] = [];
    harness.script(askToDelete(results));
    harness.command({ op: 'prompt', sessionId: 's-auto', text: '删' });
    await until(() => enqueued(harness.emitted).length === 1, '卡片进队');
    const approvalId = String(enqueued(harness.emitted)[0]?.['approvalId']);
    harness.decide(approvalId, true, '只读自动放行', { auto: true });
    await until(() => results.length === 1, '成员收到答复');
    expect(results[0]?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'ok-once' } });
    expect(stepUpdates(harness.emitted, 'call-1').at(-1)?.['approval']).toBe('auto');
  });
  it('风重启后同一条会话再问：卡号不和重启前那张撞，不被当成旧卡吞掉', async () => {
    // 审批队列存盘、重启后还在；驱动重新拉起，序号从头数。两次都在同一条成员会话里问第一个问题。
    const state = createApprovalState();
    const ids: string[] = [];
    for (let boot = 0; boot < 2; boot += 1) {
      const harness = createHarness();
      const results: Frame[] = [];
      harness.script(askQuestion(results));
      harness.command({ op: 'prompt', memberId: 'claude', sessionId: 'c3~claude', text: '跑' });
      await until(() => enqueued(harness.emitted).length === 1, '问题进队');
      const card = enqueued(harness.emitted)[0] ?? {};
      ids.push(String(card['approvalId']));
      const result = enqueueCard(state, card);
      expect(result.duplicate ?? false).toBe(false);
      // 重启前那张已经答完。
      result.card.status = 'approved';
    }
    expect(ids[0]).not.toBe(ids[1]);
    expect(state.queue).toHaveLength(2);
  });
});
