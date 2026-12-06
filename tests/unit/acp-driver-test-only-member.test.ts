/**
 * 假成员只在测试里能起：登记里标了 testOnly 的成员（fake、fake-member）在正式环境起会话直接回失败。
 * 走插件入口的真实 resolveLaunch，经命令入口看结果：起没起进程、报给用户的失败文案。
 */
import { describe, expect, it } from 'vitest';
import apply from '../../plugins/acp-driver/server/index.mjs';
import { defaultAgentArgs } from '../../plugins/acp-driver/driver.mjs';
import { defaultRegistry } from '../../plugins/member-registry/registry.mjs';
import type { AcpDriverContext, AcpDriverResources } from '../../plugins/acp-driver/driver.mjs';

interface EmittedEvent {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

interface SpawnCall {
  readonly command: string;
  readonly args: readonly string[];
}

interface Harness {
  readonly spawnCalls: SpawnCall[];
  readonly attention: () => EmittedEvent[];
  readonly runningMembers: () => unknown[];
  start(memberId: string, sessionId: string): void;
  dispose(): Promise<void>;
}

const COMMAND_EVENT = 'acp/command';
const STATE_EVENT = 'acp/state';
const ATTENTION_EVENT = 'member/attention';
const REGISTRY_SERVICE = 'member-registry:registry';

/**
 * 假作业：不真起进程，收到 JSON-RPC 请求就回包。
 * 起会话只要 initialize 和 session/new 两条，够验「起没起成」。
 */
function createHarness(): Harness {
  const spawnCalls: SpawnCall[] = [];
  const emitted: EmittedEvent[] = [];
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const stdoutListeners = new Set<(chunk: unknown) => void>();
  const stdout = {
    setEncoding(): void {
      // 字符串 chunk 不需要转码。
    },
    on(event: string, listener: (chunk: unknown) => void): void {
      if (event === 'data') stdoutListeners.add(listener);
    },
  };
  function reply(id: number, result: Record<string, unknown>): void {
    const line = `${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`;
    for (const listener of stdoutListeners) listener(line);
  }
  const job = {
    stdin: {
      write(text: string): boolean {
        const message = JSON.parse(text) as { id?: number; method?: string };
        queueMicrotask(() => {
          if (typeof message.id !== 'number' || typeof message.method !== 'string') return;
          if (message.method === 'initialize') {
            reply(message.id, { protocolVersion: 1, agentCapabilities: {} });
            return;
          }
          if (
            message.method === 'session/new' ||
            message.method === 'session/load' ||
            message.method === 'session/resume'
          ) {
            reply(message.id, { sessionId: 'acp-session-1', configOptions: [] });
          }
        });
        return true;
      },
    },
    stdout,
    dispose(): Promise<void> {
      return Promise.resolve();
    },
    killParent(): void {
      // 假作业没有真实进程。
    },
  };
  const resources = {
    job: {
      spawn(command: string, args: readonly string[]): Promise<typeof job> {
        spawnCalls.push({ command, args: [...args] });
        return Promise.resolve(job);
      },
    },
  } as unknown as AcpDriverResources;
  // 注册表用真的那份：fake、fake-member 的 testOnly 和启动命令都来自实际登记。
  const registry = defaultRegistry();
  // 普通成员：有启动命令、没标 testOnly，正式环境照常起。
  registry.register('plain', { label: '普通成员', command: 'plain-agent', args: ['--acp'] });
  const ctx: AcpDriverContext & Record<string, unknown> = {
    emit(type: string, payload: Record<string, unknown>): void {
      emitted.push({ type, payload });
      for (const listener of [...(listeners.get(type) ?? [])]) listener(payload);
    },
    on(event: string, listener: (payload: unknown) => void) {
      const set = listeners.get(event) ?? new Set<(payload: unknown) => void>();
      set.add(listener);
      listeners.set(event, set);
      return {
        dispose(): void {
          set.delete(listener);
        },
      };
    },
  };
  ctx[REGISTRY_SERVICE] = registry;
  const ready = apply(ctx, resources);
  return {
    spawnCalls,
    attention: () => emitted.filter((event) => event.type === ATTENTION_EVENT),
    // 会话真起来时驱动会报一条 running 状态。
    runningMembers: () =>
      emitted
        .filter((event) => event.type === STATE_EVENT && event.payload['status'] === 'running')
        .map((event) => event.payload['memberId']),
    start(memberId: string, sessionId: string): void {
      ctx.emit(COMMAND_EVENT, {
        type: COMMAND_EVENT,
        pluginId: 'dispatch',
        targetPluginId: 'acp-driver',
        op: 'start',
        memberId,
        sessionId,
      });
    },
    dispose: async () => {
      const stop = await ready;
      await stop();
    },
  };
}

/** 临时改环境变量，跑完还原：正式环境靠去掉 VITEST 和端到端开关来模拟。 */
async function withEnv(
  vars: Record<string, string | undefined>,
  run: () => Promise<void>,
): Promise<void> {
  const saved = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(vars)) {
    saved.set(name, process.env[name]);
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
  try {
    await run();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
}

describe('标了 testOnly 的假成员只在测试里能起', () => {
  it.each(['fake', 'fake-member'])(
    '正式环境里 %s 起会话直接回失败，不起任何进程',
    async (memberId) => {
      await withEnv({ VITEST: undefined, FENG_E2E_FAKE_MEMBERS: undefined }, async () => {
        const harness = createHarness();
        try {
          harness.start(memberId, 'sess-fake');

          await expect.poll(() => harness.attention().length).toBe(1);
          const event = harness.attention()[0];
          expect(event?.payload['memberId']).toBe(memberId);
          expect(event?.payload['sessionId']).toBe('sess-fake');
          expect(String(event?.payload['body'])).toContain(
            '测试用的假成员只在测试里能起，这次没有起会话',
          );
          // 假成员脚本一个都没起，也没报成起好了。
          expect(harness.spawnCalls).toHaveLength(0);
          expect(harness.runningMembers()).toHaveLength(0);
        } finally {
          await harness.dispose();
        }
      });
    },
  );

  it('FENG_E2E_FAKE_MEMBERS=1 时假成员照常起会话', async () => {
    await withEnv({ VITEST: undefined, FENG_E2E_FAKE_MEMBERS: '1' }, async () => {
      const harness = createHarness();
      try {
        harness.start('fake-member', 'sess-fake');

        await expect.poll(() => harness.spawnCalls.length).toBe(1);
        expect(harness.spawnCalls[0]?.command).toBe(process.execPath);
        expect(harness.spawnCalls[0]?.args).toEqual([...defaultAgentArgs()]);
        await expect.poll(() => harness.runningMembers()).toContain('fake-member');
        expect(harness.attention()).toHaveLength(0);
      } finally {
        await harness.dispose();
      }
    });
  });

  it('单测环境里假成员照常起会话', async () => {
    await withEnv({ VITEST: 'true', FENG_E2E_FAKE_MEMBERS: undefined }, async () => {
      const harness = createHarness();
      try {
        harness.start('fake-member', 'sess-fake');

        await expect.poll(() => harness.spawnCalls.length).toBe(1);
        expect(harness.spawnCalls[0]?.command).toBe(process.execPath);
        await expect.poll(() => harness.runningMembers()).toContain('fake-member');
        expect(harness.attention()).toHaveLength(0);
      } finally {
        await harness.dispose();
      }
    });
  });

  it('普通成员在正式环境里不受影响，照常起会话', async () => {
    await withEnv({ VITEST: undefined, FENG_E2E_FAKE_MEMBERS: undefined }, async () => {
      const harness = createHarness();
      try {
        harness.start('plain', 'sess-plain');

        await expect.poll(() => harness.spawnCalls.length).toBe(1);
        expect(harness.spawnCalls[0]?.command).toBe('plain-agent');
        expect(harness.spawnCalls[0]?.args).toEqual(['--acp']);
        await expect.poll(() => harness.runningMembers()).toContain('plain');
        expect(harness.attention()).toHaveLength(0);
      } finally {
        await harness.dispose();
      }
    });
  });
});
