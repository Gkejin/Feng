import { describe, expect, it } from 'vitest';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';

interface Emitted {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

function harness() {
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
  const emitted: Emitted[] = [];
  const ctx = {
    on(event: string, listener: (payload: unknown) => void) {
      const set = listeners.get(event) ?? new Set<(payload: Record<string, unknown>) => void>();
      const wrapped = (payload: Record<string, unknown>) => listener(payload);
      set.add(wrapped);
      listeners.set(event, set);
      return { dispose: () => set.delete(wrapped) };
    },
    emit(event: string, payload: Record<string, unknown>) {
      emitted.push({ type: event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
  };
  const resources = {
    job: {
      // 这个用例走的是命令失败兜底，不该真起进程；一旦起了就报错，让用例失败。
      spawn(): Promise<never> {
        return Promise.reject(new Error('兜底用例不该起成员进程'));
      },
    },
  };
  const driver = createAcpDriver(ctx, resources, { cwd: process.cwd() });
  driver.apply();
  const attention = () => emitted.filter((event) => event.type === 'member/attention');
  const logs = () => emitted.filter((event) => event.type === 'plugin/log');
  return {
    driver,
    attention,
    logs,
    emit: (event: string, payload: Record<string, unknown>) => ctx.emit(event, payload),
  };
}

/** 一条会让驱动抛错的命令：未知 op 会走到 handleNow 末尾的「未知的 ACP 命令」。 */
function failingCommand(memberId?: string): Record<string, unknown> {
  return {
    type: 'acp/command',
    pluginId: 'dispatch',
    targetPluginId: 'acp-driver',
    op: 'x-unhandled-op',
    sessionId: 'sess-failure',
    ...(memberId === undefined ? {} : { memberId }),
  };
}

describe('ACP 命令失败的兜底事件带真实成员号', () => {
  it('命令失败时事件带的是命令里的成员号，不是写死的假成员', async () => {
    const { driver, attention, emit } = harness();
    emit('acp/command', failingCommand('member-42'));

    await expect.poll(() => attention().length).toBe(1);

    const event = attention()[0];
    expect(event?.payload['memberId']).toBe('member-42');
    expect(event?.payload['sessionId']).toBe('sess-failure');
    expect(String(event?.payload['body'])).toContain('x-unhandled-op');
    await driver.dispose();
  });

  it('命令里确实没有成员号才退回默认成员', async () => {
    const { driver, attention, emit } = harness();
    emit('acp/command', failingCommand());

    await expect.poll(() => attention().length).toBe(1);

    expect(attention()[0]?.payload['memberId']).toBe('fake-member');
    await driver.dispose();
  });

  it('命令失败时基座日志写明成员、会话号和原因', async () => {
    const { driver, logs, emit } = harness();
    emit('acp/command', failingCommand('member-42'));

    await expect.poll(() => logs().length).toBe(1);

    const event = logs()[0];
    expect(event?.payload['level']).toBe('warn');
    const messageValue = event?.payload['message'];
    const message = typeof messageValue === 'string' ? messageValue : '';
    // 兜底接的是所有 ACP 命令，日志里要写清是哪条命令失败，不一律叫「起会话失败」。
    expect(message).toContain(
      'ACP 命令失败（x-unhandled-op）：成员 member-42，会话 sess-failure：',
    );
    await driver.dispose();
  });

  it('发话命令失败时日志写的是发话那条命令名', async () => {
    const { driver, logs, emit } = harness();
    emit('acp/command', {
      type: 'acp/command',
      pluginId: 'dispatch',
      targetPluginId: 'acp-driver',
      op: 'prompt',
      memberId: 'member-7',
      sessionId: 'sess-prompt',
    });

    // 会话起不来（这里的成员进程被故意设成起不来），失败从发话这条命令上冒出来。
    await expect.poll(() => logs().length).toBe(1);

    const messageValue = logs()[0]?.payload['message'];
    const message = typeof messageValue === 'string' ? messageValue : '';
    expect(message).toContain('ACP 命令失败（prompt）：成员 member-7，会话 sess-prompt：');
    expect(message).not.toContain('起会话失败');
    await driver.dispose();
  });
});
