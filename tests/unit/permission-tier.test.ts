import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PERMISSION_TIER,
  DEFAULT_PERMISSION_TIER_SETTING_KEY,
  normalizePermissionTier,
  PERMISSION_TIER_LABELS,
  PERMISSION_TIERS,
  resolveSessionTier,
  SETTING_DEFINITIONS,
} from '@feng/contracts';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';
import type { AcpDriverContext, AcpDriverResources } from '../../plugins/acp-driver/driver.mjs';

/**
 * G2 权限档：会话自己的档、跟默认档，以及驱动按档判成员的权限请求。
 * 假成员都在内存里，不起进程；它上报一个有「ask」档的 mode 配置，好看驱动有没有切过去。
 */

interface Frame {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
}

type Script = (agent: Agent, params: Record<string, unknown>) => Promise<string>;

interface Agent {
  request(method: string, params: Record<string, unknown>): Promise<Frame>;
}

const OPTIONS = [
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

function harness() {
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

async function until(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`等不到：${label}`);
}

function asks(steps: { kind: string; path: string }[]): Script {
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

describe('权限档契约', () => {
  it('三档按从严到松排，各有中文名；默认是工作区内修改', () => {
    expect(PERMISSION_TIERS).toEqual(['read-only', 'workspace-write', 'full']);
    expect(Object.keys(PERMISSION_TIER_LABELS)).toEqual([...PERMISSION_TIERS]);
    expect(DEFAULT_PERMISSION_TIER).toBe('workspace-write');
  });

  it('会话没定档就跟设置里的默认档，定过用自己的', () => {
    expect(resolveSessionTier(undefined, 'full')).toEqual({ tier: 'full', source: 'default' });
    expect(resolveSessionTier('read-only', 'full')).toEqual({
      tier: 'read-only',
      source: 'session',
    });
    // 旧数据、乱填的值：都退到默认档。
    expect(resolveSessionTier('管家', 'oops')).toEqual({
      tier: 'workspace-write',
      source: 'default',
    });
    expect(normalizePermissionTier('x', 'read-only')).toBe('read-only');
  });

  it('设置里登记了默认档，可选值就是三档', () => {
    const definition = SETTING_DEFINITIONS.find(
      (item) => item.key === DEFAULT_PERMISSION_TIER_SETTING_KEY,
    );
    expect(definition?.group).toBe('安全');
    expect(definition?.defaultValue).toBe(DEFAULT_PERMISSION_TIER);
    expect(definition?.allowed).toEqual([...PERMISSION_TIERS]);
  });
});

describe('驱动按会话权限档判成员的请求', () => {
  it('绑了工作区：工作区里的改动直接放行，工作区外和删文件出卡，成员切到每次都问', async () => {
    const h = harness();
    h.script(
      asks([
        { kind: 'edit', path: '/proj/src/a.ts' },
        { kind: 'edit', path: '/other/b.ts' },
        { kind: 'delete', path: '/proj/old.txt' },
      ]),
    );
    h.prompt({ permissionTier: 'workspace-write', workspaces: ['/proj'], cwd: '/proj' });
    await until(() => h.cards().length === 2, '两张卡');
    expect(h.modeSwitches()).toEqual(['ask']);
    await until(() => h.answers().length === 1, '工作区内那步放行');
    expect(h.answers()[0]).toEqual({ outcome: { outcome: 'selected', optionId: 'ok-once' } });
    const [outside, removal] = h.cards();
    expect(outside?.['scopeReason']).toBe('outside-workspace');
    expect(outside?.['permissionTier']).toBe('workspace-write');
    expect(String(outside?.['scopeNote'])).toContain('工作区外');
    expect(removal?.['scopeReason']).toBe('delete');
  });

  it('仅可查看：读直接放行，改文件出卡', async () => {
    const h = harness();
    h.script(
      asks([
        { kind: 'read', path: '/work/copy/a.ts' },
        { kind: 'edit', path: '/work/copy/a.ts' },
      ]),
    );
    h.prompt({ permissionTier: 'read-only' });
    await until(() => h.cards().length === 1 && h.answers().length === 1, '一放一问');
    expect(h.cards()[0]?.['scopeReason']).toBe('read-only');
    expect(h.modeSwitches()).toEqual(['ask']);
  });

  it('完全权限没绑工作区：改文件直接放行，碰 .env 照样出卡，不动成员的模式', async () => {
    const h = harness();
    h.script(
      asks([
        { kind: 'edit', path: '/work/copy/a.ts' },
        { kind: 'edit', path: '/work/copy/.env' },
      ]),
    );
    h.prompt({ permissionTier: 'full' });
    await until(() => h.cards().length === 1 && h.answers().length === 1, '一放一问');
    expect(h.cards()[0]?.['scopeReason']).toBe('always-ask');
    expect(h.modeSwitches()).toEqual([]);
  });

  it('默认档没绑工作区：和升级前一样每件都出卡，卡上不多写理由', async () => {
    const h = harness();
    h.script(asks([{ kind: 'edit', path: '/work/copy/a.ts' }]));
    h.prompt({ permissionTier: 'workspace-write', workspaces: [] });
    await until(() => h.cards().length === 1, '出卡');
    expect(h.cards()[0]?.['scopeReason']).toBeUndefined();
    expect(h.answers()).toEqual([]);
    expect(h.modeSwitches()).toEqual([]);
  });

  it('没带档位的老调用方（派活等）：不判，照旧出卡', async () => {
    const h = harness();
    h.script(asks([{ kind: 'read', path: '/work/copy/a.ts' }]));
    h.prompt({});
    await until(() => h.cards().length === 1, '出卡');
    expect(h.cards()[0]?.['scopeReason']).toBeUndefined();
    expect(h.modeSwitches()).toEqual([]);
  });

  it('解绑工作区回到默认档：切回成员原来的模式', async () => {
    const h = harness();
    h.prompt({ permissionTier: 'workspace-write', workspaces: ['/proj'], cwd: '/proj' });
    await until(() => h.modeSwitches().length === 1, '切到每次都问');
    h.prompt({ permissionTier: 'workspace-write', workspaces: [] });
    await until(() => h.modeSwitches().length === 2, '切回去');
    expect(h.modeSwitches()).toEqual(['ask', 'acceptEdits']);
  });
});
