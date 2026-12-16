/**
 * 驱动权限判定的单测用假件：假成员都在内存里，不起进程；它上报一个有「ask」档的 mode 配置，
 * 好看驱动有没有切过去。permission-tier 和 plan-mode-lock 两组共用。
 */
import { createAcpDriver } from '../../../plugins/acp-driver/driver.mjs';
import type { AcpDriverContext, AcpDriverResources } from '../../../plugins/acp-driver/driver.mjs';

export interface Frame {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
}

export type Script = (agent: Agent, params: Record<string, unknown>) => Promise<string>;

export interface Agent {
  request(method: string, params: Record<string, unknown>): Promise<Frame>;
}

export const OPTIONS = [
  { optionId: 'ok-once', name: '允许', kind: 'allow_once' },
  { optionId: 'ok-always', name: '总是允许', kind: 'allow_always' },
  { optionId: 'no-once', name: '不允许', kind: 'reject_once' },
];

const MODE_OPTION = {
  id: 'mode',
  value: 'acceptEdits',
  options: [
    { id: 'acceptEdits', value: 'acceptEdits' },
    { id: 'ask', value: 'ask' },
  ],
};

export function harness() {
  const emitted: { type: string; payload: Record<string, unknown> }[] = [];
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const fromDriver: Frame[] = [];
  const scripts: Script[] = [];
  const ctx: AcpDriverContext = {
    emit(type, payload) {
      emitted.push({ type, payload });
      for (const listener of [...(listeners.get(type) ?? [])]) listener(payload);
    },
    on(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
      return { dispose: () => void set.delete(listener) };
    },
  };
  function makeJob() {
    const out = new Set<(chunk: unknown) => void>();
    const waiting = new Map<number, (frame: Frame) => void>();
    let nextId = 1000;
    const send = (message: Record<string, unknown>): void => {
      for (const listener of out) listener(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    };
    const agent: Agent = {
      request(method, params) {
        const id = nextId++;
        return new Promise((resolve) => {
          waiting.set(id, resolve);
          send({ id, method, params });
        });
      },
    };
    const handle = (frame: Frame): void => {
      if (typeof frame.id === 'number' && frame.method === undefined) {
        waiting.get(frame.id)?.(frame);
        waiting.delete(frame.id);
        return;
      }
      if (typeof frame.id !== 'number' || frame.method === undefined) return;
      const id = frame.id;
      if (frame.method === 'initialize') send({ id, result: { protocolVersion: 1 } });
      else if (frame.method === 'session/load' || frame.method === 'session/resume') {
        send({ id, error: { code: -32601, message: '续不上' } });
      } else if (frame.method === 'session/new') {
        send({ id, result: { sessionId: 'agent-1', configOptions: [{ ...MODE_OPTION }] } });
      } else if (frame.method === 'session/prompt') {
        const script = scripts.shift() ?? (() => Promise.resolve('end_turn'));
        void script(agent, frame.params ?? {}).then((stopReason) => {
          send({ id, result: { stopReason } });
        });
      } else send({ id, result: {} });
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
          if (event === 'data') out.add(listener);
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
    cwd: '/work/copy',
    resolveMember: (memberId: string) => ({ label: memberId }),
  });
  driver.apply();
  return {
    emitted,
    fromDriver,
    script(next: Script): void {
      scripts.push(next);
    },
    prompt(extra: Record<string, unknown>): void {
      ctx.emit('acp/command', {
        type: 'acp/command',
        pluginId: 'groups',
        targetPluginId: 'acp-driver',
        op: 'prompt',
        memberId: 'claude',
        sessionId: 'conv-1~claude',
        conversationId: 'conv-1',
        text: '干活',
        ...extra,
      });
    },
    cards(): Record<string, unknown>[] {
      return emitted
        .filter((e) => e.type === 'approvals/command' && e.payload['op'] === 'enqueue')
        .map((e) => e.payload['card'] as Record<string, unknown>);
    },
    modeSwitches(): unknown[] {
      return fromDriver
        .filter((frame) => frame.method === 'session/set_config_option')
        .map((frame) => frame.params?.['value']);
    },
    answers(): Record<string, unknown>[] {
      return fromDriver
        .flatMap((frame) => (frame.method === undefined && frame.result ? [frame.result] : []))
        .filter((result) => 'outcome' in result);
    },
  };
}

export async function until(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`等不到：${label}`);
}

export function asks(steps: { kind: string; path: string }[]): Script {
  return async (agent, params) => {
    const pending: Promise<Frame>[] = [];
    for (const [index, step] of steps.entries()) {
      const answer = agent.request('session/request_permission', {
        sessionId: String(params['sessionId']),
        toolCall: {
          toolCallId: `call-${index}`,
          title: `${step.kind} ${step.path}`,
          kind: step.kind,
          locations: [{ path: step.path }],
        },
        options: OPTIONS,
      });
      pending.push(answer);
    }
    // 等成员拿到答复再收这一轮：出卡的那几步一直挂着，这一轮就一直不收，卡不会被收轮撤掉。
    await Promise.all(pending);
    return 'end_turn';
  };
}
