import { describe, expect, it } from 'vitest';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';
import type { AcpDriverContext, AcpDriverResources } from '../../plugins/acp-driver/driver.mjs';

const MEMBER_UPDATE_EVENT = 'member/update';

interface Emitted {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

/** 假成员作业：回 initialize/session/new，能把成员报的 session/update 注进来。 */
function createHarness() {
  const events: Emitted[] = [];
  const stdoutListeners = new Set<(chunk: unknown) => void>();

  function replyLine(line: string): void {
    for (const listener of stdoutListeners) listener(`${line}\n`);
  }

  const job = {
    stdin: {
      write(text: string): boolean {
        let message: { readonly id?: number; readonly method?: string };
        try {
          message = JSON.parse(text) as { readonly id?: number; readonly method?: string };
        } catch {
          return true;
        }
        const id = message.id;
        queueMicrotask(() => {
          if (typeof id !== 'number') return;
          if (message.method === 'initialize') {
            replyLine(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 2 } }));
          } else if (
            message.method === 'session/new' ||
            message.method === 'session/load' ||
            message.method === 'session/resume'
          ) {
            replyLine(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 'acp-quota' } }));
          } else {
            replyLine(JSON.stringify({ jsonrpc: '2.0', id, result: {} }));
          }
        });
        return true;
      },
    },
    stdout: {
      setEncoding(): void {
        // 字符串 chunk 不需要转码。
      },
      on(event: string, listener: (chunk: unknown) => void): void {
        if (event === 'data') stdoutListeners.add(listener);
      },
    },
    killParent(): void {
      // 假作业没有真进程可结束。
    },
    dispose(): Promise<void> {
      return Promise.resolve();
    },
  };
  const resources = {
    job: {
      spawn(): Promise<typeof job> {
        return Promise.resolve(job);
      },
    },
  } as unknown as AcpDriverResources;
  const ctx: AcpDriverContext = {
    emit(event, payload): void {
      events.push({ type: event, payload });
    },
    on() {
      return { dispose: () => undefined };
    },
  };

  /** 成员报一帧额度更新，走 stdio 通知这条真路。 */
  function reportQuota(update: Record<string, unknown>): void {
    replyLine(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update } }));
  }

  return {
    ctx,
    resources,
    reportQuota,
    sessionEnvs: (sessionId: string) =>
      events.filter(
        (event) => event.type === 'session/env' && event.payload['sessionId'] === sessionId,
      ),
    memberUpdates: (sessionId: string) =>
      events.filter(
        (event) => event.type === MEMBER_UPDATE_EVENT && event.payload['sessionId'] === sessionId,
      ),
  };
}

/** 报一帧额度更新后，驱动交出的那条 member/update 的 quota 字段。 */
async function quotaForwarded(window: string, resetAt: number) {
  const harness = createHarness();
  const driver = createAcpDriver(harness.ctx, harness.resources, { cwd: process.cwd() });
  driver.apply();
  try {
    await driver.handle({ op: 'start', memberId: 'm-quota', sessionId: 'sess-quota' });

    const before = harness.memberUpdates('sess-quota').length;
    harness.reportQuota({ sessionUpdate: 'quota', window, resetAt });
    await tick();

    // 这一帧只该投影出一条 member/update。
    const added = harness.memberUpdates('sess-quota').slice(before);
    expect(added).toHaveLength(1);
    const update = added[0]!;
    expect(update.payload['kind']).toBe('quota');

    const quota = update.payload['quota'];
    expect(typeof quota).toBe('object');
    return quota as Record<string, unknown>;
  } finally {
    await driver.dispose();
  }
}

describe('成员报的额度更新交给派活', () => {
  it('five_hour 档带 window 和 resetAt 交给派活', async () => {
    const resetAt = 1770000000123;
    const quota = await quotaForwarded('five_hour', resetAt);
    expect(quota['window']).toBe('five_hour');
    expect(quota['resetAt']).toBe(resetAt);
  });

  it('weekly 档带 window 和 resetAt 交给派活', async () => {
    const resetAt = 1770500000999;
    const quota = await quotaForwarded('weekly', resetAt);
    expect(quota['window']).toBe('weekly');
    expect(quota['resetAt']).toBe(resetAt);
  });
});

describe('成员自己报配置变了（config_option_update）', () => {
  it('风回完一句报了实际用的模型：右栏「工作环境」拿到模型名，时间线不多一行（真机复测第 3 条）', async () => {
    const harness = createHarness();
    const driver = createAcpDriver(harness.ctx, harness.resources, { cwd: process.cwd() });
    driver.apply();
    try {
      await driver.handle({ op: 'start', memberId: 'feng', sessionId: 'sess-model' });
      expect(harness.sessionEnvs('sess-model').at(-1)?.payload['model']).toBe('');
      const before = harness.memberUpdates('sess-model').length;
      harness.reportQuota({
        sessionUpdate: 'config_option_update',
        configOptions: [
          { id: 'mode', currentValue: 'work' },
          { id: 'model', currentValue: 'gpt-5.4' },
        ],
      });
      await tick();
      expect(harness.sessionEnvs('sess-model').at(-1)?.payload['model']).toBe('gpt-5.4');
      expect(harness.memberUpdates('sess-model').slice(before)).toHaveLength(0);
    } finally {
      await driver.dispose();
    }
  });
});
