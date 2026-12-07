/**
 * 覆盖：审批拒绝的理由和「改一步再批准」的改法，随决定作为下一条消息交给提申请的成员。
 * 批准、自动放行、没写理由的拒绝都不发；成员停着时照旧撤回签条。
 */
import { describe, expect, it } from 'vitest';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';
import type { AcpDriverResources } from '../../plugins/acp-driver/driver.mjs';

const approvalsServer = (await import('../../plugins/approvals/server/index.mjs')) as unknown as {
  default: (ctx: unknown) => Promise<void>;
};

interface Frame {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
}

interface AgentTools {
  request(method: string, params: Record<string, unknown>): Promise<Frame>;
  update(sessionId: string, update: Record<string, unknown>): void;
}

type PromptScript = (agent: AgentTools, params: Record<string, unknown>) => Promise<string>;

const ALLOW_REJECT = [
  { optionId: 'ok-once', name: '允许', kind: 'allow_once' },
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

const SESSION_ID = 'conv-1~claude';

async function createHarness() {
  const emitted: { type: string; payload: Record<string, unknown> }[] = [];
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const fromDriver: Frame[] = [];
  const answers: Frame[] = [];
  const scripts: PromptScript[] = [];

  const ctx = {
    emit(type: string, payload: Record<string, unknown>): void {
      emitted.push({ type, payload });
      for (const listener of [...(listeners.get(type) ?? [])]) {
        listener(payload);
      }
    },
    on(type: string, listener: (payload: unknown) => void): { dispose(): void } {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
      return {
        dispose: () => {
          set.delete(listener);
        },
      };
    },
    effect(callback: () => (() => void) | void): unknown {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };

  function makeJob() {
    const stdoutListeners = new Set<(chunk: unknown) => void>();
    const waiting = new Map<number, (frame: Frame) => void>();
    let nextAgentId = 1000;
    const send = (message: Record<string, unknown>): void => {
      for (const listener of stdoutListeners) {
        listener(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
      }
    };
    const tools: AgentTools = {
      request(method, params) {
        const id = nextAgentId++;
        return new Promise<Frame>((resolve) => {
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
        send({ id, error: { code: -32601, message: '续不上' } });
      } else if (frame.method === 'session/new') {
        send({ id, result: { sessionId: 'agent-1' } });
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
          }
        },
      },
      dispose: () => Promise.resolve(),
      killParent: () => undefined,
    };
  }

  const resources: AcpDriverResources = {
    job: { spawn: () => Promise.resolve(makeJob()) },
  };
  const driver = createAcpDriver(ctx, resources, {
    cwd: 'C:\\work\\copy',
    resolveMember: () => ({ label: 'Claude Code' }),
  });
  driver.apply();
  await approvalsServer.default(ctx);

  /** 驱动写给成员的 session/prompt 正文，按发送顺序。 */
  function promptTexts(): string[] {
    return fromDriver
      .filter((frame) => frame.method === 'session/prompt')
      .map((frame) => {
        const prompt = frame.params?.['prompt'];
        const first = Array.isArray(prompt)
          ? (prompt[0] as Record<string, unknown> | undefined)
          : undefined;
        const text = first?.['text'];
        return typeof text === 'string' ? text : '';
      });
  }

  function command(payload: Record<string, unknown>): void {
    ctx.emit('acp/command', {
      type: 'acp/command',
      pluginId: 'dispatch',
      targetPluginId: 'acp-driver',
      ...payload,
    });
  }

  /** 审批插件的命令走 approvals/command，prompt、暂停这一类才走 acp/command。 */
  function approval(payload: Record<string, unknown>): void {
    ctx.emit('approvals/command', {
      type: 'approvals/command',
      pluginId: 'approvals',
      ...payload,
    });
  }

  function operations(op: string): Record<string, unknown>[] {
    return emitted
      .filter((event) => event.type === 'approvals/command' && event.payload['op'] === op)
      .map((event) => event.payload);
  }

  function scriptAskDelete(): void {
    scripts.push(async (agent, params) => {
      const sessionId = String(params['sessionId']);
      agent.update(sessionId, { sessionUpdate: 'tool_call', ...DELETE_CALL });
      answers.push(
        await agent.request('session/request_permission', {
          sessionId,
          toolCall: DELETE_CALL,
          options: ALLOW_REJECT,
        }),
      );
      return 'end_turn';
    });
  }

  return { driver, command, approval, promptTexts, operations, answers, scriptAskDelete, emitted };
}

async function until<T>(predicate: () => T | undefined, label: string): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const value = predicate();
    if (value !== undefined) {
      return value;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`等不到：${label}`);
}

async function openCard(harness: Awaited<ReturnType<typeof createHarness>>) {
  harness.scriptAskDelete();
  harness.command({
    op: 'prompt',
    memberId: 'claude',
    sessionId: SESSION_ID,
    conversationId: 'conv-1',
    text: '清一下构建目录',
  });
  return until(() => harness.operations('enqueue')[0]?.['card'], '卡片进队');
}

describe('拒绝的理由和改法交到成员手里', () => {
  it('带理由拒绝：理由作为下一条消息发给提申请的成员', async () => {
    const harness = await createHarness();
    const card = (await openCard(harness)) as Record<string, unknown>;
    harness.approval({
      op: 'reject',
      sessionId: SESSION_ID,
      approvalId: String(card['approvalId']),
      reason: '先备份再删',
    });
    const note = await until(() => harness.promptTexts()[1], '理由作为下一条消息');
    expect(note).toBe('你申请的「删除旧的构建目录」没批。用户说：先备份再删。');
    expect(harness.promptTexts()).toHaveLength(2);
    const answer = await until(() => harness.answers[0], '权限答复');
    expect(answer.result).toEqual({ outcome: { outcome: 'selected', optionId: 'no-once' } });
  });

  it('先「改一步」再拒绝：消息里带着改后的命令和路径', async () => {
    const harness = await createHarness();
    const card = (await openCard(harness)) as Record<string, unknown>;
    const approvalId = String(card['approvalId']);
    harness.approval({
      op: 'edit',
      sessionId: SESSION_ID,
      approvalId,
      patch: { option: '缩小到指定文件', paths: ['C:\\work\\copy\\safe.txt'] },
    });
    harness.approval({
      op: 'reject',
      sessionId: SESSION_ID,
      approvalId,
      reason: '改一下再来：只动 C:\\work\\copy\\safe.txt',
    });
    const note = await until(() => harness.promptTexts()[1], '改法作为下一条消息');
    expect(note).toContain('你申请的「删除旧的构建目录」没批。');
    expect(note).toContain('用户说：改一下再来：只动 C:\\work\\copy\\safe.txt。');
    expect(note).toContain('照这个重新申请：命令 rm -rf build；只动 C:\\work\\copy\\safe.txt');
    expect(harness.promptTexts()).toHaveLength(2);
  });

  it('批准不多发消息，成员照常按「这一次允许」接着跑', async () => {
    const harness = await createHarness();
    const card = (await openCard(harness)) as Record<string, unknown>;
    harness.approval({
      op: 'approve',
      sessionId: SESSION_ID,
      approvalId: String(card['approvalId']),
      reason: '可以',
    });
    const answer = await until(() => harness.answers[0], '权限答复');
    expect(answer.result).toEqual({ outcome: { outcome: 'selected', optionId: 'ok-once' } });
    await until(
      () =>
        harness.emitted.some(
          (event) => event.type === 'member/attention' && event.payload['reason'] === 'completed',
        ),
      '这一轮完成',
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(harness.promptTexts()).toHaveLength(1);
  });

  it('拒绝没写理由也没有改法：不往成员那边多发一句', async () => {
    const harness = await createHarness();
    const card = (await openCard(harness)) as Record<string, unknown>;
    harness.approval({
      op: 'reject',
      sessionId: SESSION_ID,
      approvalId: String(card['approvalId']),
      reason: '',
    });
    await until(() => harness.answers[0], '权限答复');
    await until(
      () =>
        harness.emitted.some(
          (event) => event.type === 'member/attention' && event.payload['reason'] === 'completed',
        ),
      '这一轮完成',
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(harness.promptTexts()).toHaveLength(1);
  });

  it('成员停着时撤回签条那条路不变：答取消，卡片撤回，不补发理由', async () => {
    const harness = await createHarness();
    const card = (await openCard(harness)) as Record<string, unknown>;
    const approvalId = String(card['approvalId']);
    harness.command({ op: 'pause-member', memberId: 'claude' });
    await until(() => harness.operations('withdraw')[0], '暂停时撤回签条');
    harness.approval({ op: 'reject', sessionId: SESSION_ID, approvalId, reason: '先备份再删' });
    const answer = await until(() => harness.answers[0], '权限答复');
    expect(answer.result).toEqual({ outcome: { outcome: 'cancelled' } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(harness.operations('withdraw').map((op) => op['approvalId'])).toEqual([approvalId]);
    expect(harness.operations('withdraw')[0]?.['reason']).toBe('成员进程已暂停');
    expect(harness.promptTexts()).toHaveLength(1);
  });
});
