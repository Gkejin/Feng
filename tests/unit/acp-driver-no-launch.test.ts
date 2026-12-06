import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { createAcpDriver, defaultAgentArgs } from '../../plugins/acp-driver/driver.mjs';
import type {
  AcpDriverContext,
  AcpDriverLaunchResolution,
  AcpDriverResources,
} from '../../plugins/acp-driver/driver.mjs';

interface EmittedEvent {
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

interface SpawnCall {
  readonly command: string;
  readonly args: readonly string[];
}

interface HarnessOptions {
  readonly resolveLaunch?: (
    memberId: string,
    overrides: Record<string, unknown>,
  ) => AcpDriverLaunchResolution | null;
}

/**
 * 假作业：不真起进程，收到 JSON-RPC 请求就按官方 v1 格式回包。
 * 起会话只要 initialize 和 session/new 两条，够验「起没起成」。
 */
function createHarness(options: HarnessOptions = {}) {
  const spawnCalls: SpawnCall[] = [];
  const events: EmittedEvent[] = [];
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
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
        const message = JSON.parse(text) as {
          id?: number;
          method?: string;
        };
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
  const ctx: AcpDriverContext = {
    emit(event: string, payload: Record<string, unknown>): void {
      events.push({ event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
    on(event: string, listener: (payload: unknown) => void) {
      const set = listeners.get(event) ?? new Set<(payload: Record<string, unknown>) => void>();
      const wrapped = (payload: Record<string, unknown>) => listener(payload);
      set.add(wrapped);
      listeners.set(event, set);
      return { dispose: () => set.delete(wrapped) };
    },
  };
  const driver = createAcpDriver(ctx, resources, {
    cwd: tmpdir(),
    ...(options.resolveLaunch === undefined ? {} : { resolveLaunch: options.resolveLaunch }),
  });
  const attention = () => events.filter((item) => item.event === 'member/attention');
  return {
    driver,
    spawnCalls,
    attention,
    emit: (event: string, payload: Record<string, unknown>) => ctx.emit(event, payload),
  };
}

/** 只登记了元数据、没有启动命令的成员（codex 这类）：注册表给的就是这份完整结果。 */
function metadataOnlyLaunch(): AcpDriverLaunchResolution {
  return { launch: null, unsupported: true, ignored: ['model'], message: '这个成员不支持单设模型' };
}

/** 把 vitest 的测试标记藏起来，模拟正式运行：正式用不能拿假成员脚本顶上。 */
function hideTestMarker(): () => void {
  const saved = process.env['VITEST'];
  delete process.env['VITEST'];
  return () => {
    if (saved === undefined) {
      delete process.env['VITEST'];
    } else {
      process.env['VITEST'] = saved;
    }
  };
}

describe('没有启动命令的成员起会话回失败，不回落到假成员', () => {
  it('正式环境里只登记了元数据的成员起会话直接失败，不起任何进程', async () => {
    const restore = hideTestMarker();
    try {
      const harness = createHarness({ resolveLaunch: metadataOnlyLaunch });

      await expect(
        harness.driver.handle({ op: 'start', memberId: 'codex', sessionId: 'sess-codex' }),
      ).rejects.toThrow('这个成员还没有接入启动命令');

      // 假成员脚本一个都没起，也没把「起不来」说成别的提醒。
      expect(harness.spawnCalls).toHaveLength(0);
      expect(harness.attention()).toHaveLength(0);
      await harness.driver.dispose();
    } finally {
      restore();
    }
  });

  it('这条失败经命令入口播报给用户，正文写明没有接入启动命令', async () => {
    const restore = hideTestMarker();
    try {
      const harness = createHarness({ resolveLaunch: metadataOnlyLaunch });
      harness.driver.apply();

      harness.emit('acp/command', {
        type: 'acp/command',
        pluginId: 'dispatch',
        targetPluginId: 'acp-driver',
        op: 'start',
        memberId: 'codex',
        sessionId: 'sess-codex',
      });

      await expect.poll(() => harness.attention().length).toBe(1);
      const event = harness.attention()[0];
      expect(event?.payload['memberId']).toBe('codex');
      expect(event?.payload['sessionId']).toBe('sess-codex');
      expect(String(event?.payload['body'])).toContain('这个成员还没有接入启动命令');
      expect(harness.spawnCalls).toHaveLength(0);
      await harness.driver.dispose();
    } finally {
      restore();
    }
  });

  it('单测环境仍回落到假成员脚本，现有用例照旧能起会话', async () => {
    process.env['VITEST'] = 'true';
    const harness = createHarness({ resolveLaunch: () => null });

    const session = await harness.driver.handle({
      op: 'start',
      memberId: 'codex',
      sessionId: 'sess-codex',
    });

    expect(session).toBeUndefined();
    expect(harness.spawnCalls).toHaveLength(1);
    expect(harness.spawnCalls[0]?.command).toBe(process.execPath);
    expect(harness.spawnCalls[0]?.args).toEqual([...defaultAgentArgs()]);
    expect(harness.attention()).toHaveLength(0);
    await harness.driver.dispose();
  });
});

describe('模型覆盖没生效时发提醒', () => {
  it('resolveLaunch 回 unsupported 时发 member/attention，说明这一轮用的不是选的那个模型', async () => {
    process.env['VITEST'] = 'true';
    const harness = createHarness({
      resolveLaunch: () => ({
        launch: { command: 'member-default-agent', args: ['--acp'] },
        unsupported: true,
        ignored: ['model'],
        message: '这个成员不支持单设模型',
      }),
    });

    await harness.driver.handle({
      op: 'start',
      memberId: 'plain',
      sessionId: 'sess-plain',
      model: 'gpt-5',
    });

    // 会话照成员自己的默认配置起来，覆盖没生效这件事单独提醒。
    expect(harness.spawnCalls[0]?.command).toBe('member-default-agent');
    expect(harness.spawnCalls[0]?.args).toEqual(['--acp']);
    expect(harness.attention()).toHaveLength(1);
    const event = harness.attention()[0];
    expect(event?.payload['memberId']).toBe('plain');
    expect(event?.payload['sessionId']).toBe('sess-plain');
    expect(event?.payload['title']).toBe('模型覆盖没生效');
    expect(event?.payload['reason']).toBe('aborted');
    expect(String(event?.payload['body'])).toContain('这个成员不支持单设模型');
    expect(String(event?.payload['body'])).toContain('model');
    await harness.driver.dispose();
  });

  it('覆盖生效（unsupported 为 false）时不发这条提醒', async () => {
    process.env['VITEST'] = 'true';
    const harness = createHarness({
      resolveLaunch: () => ({
        launch: { command: 'member-default-agent', args: ['--acp'] },
        unsupported: false,
        ignored: [],
        message: '',
      }),
    });

    await harness.driver.handle({
      op: 'start',
      memberId: 'plain',
      sessionId: 'sess-plain',
      model: 'gpt-5',
    });

    expect(harness.attention()).toHaveLength(0);
    await harness.driver.dispose();
  });
});
