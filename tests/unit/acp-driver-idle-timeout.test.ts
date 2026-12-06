import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';

interface Emitted {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

interface Sent {
  readonly method: string;
  readonly id?: number;
}

/** 假成员：initialize / session/new 立刻回；session/prompt 挂着不回，模拟成员假死。 */
function harness(idleTimeoutMs: number) {
  vi.useFakeTimers();
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
  const emitted: Emitted[] = [];
  const sent: Sent[] = [];
  let stdout: PassThrough | null = null;

  const ctx = {
    on(event: string, listener: (payload: Record<string, unknown>) => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return { dispose: () => set.delete(listener) };
    },
    emit(event: string, payload: Record<string, unknown>) {
      emitted.push({ type: event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
  };
  const resources = {
    job: {
      spawn(): Promise<unknown> {
        const stdin = new PassThrough();
        const out = new PassThrough();
        stdout = out;
        stdin.setEncoding('utf8');
        let buffer = '';
        stdin.on('data', (chunk: string) => {
          buffer += chunk;
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (line.trim() === '') continue;
            const message = JSON.parse(line) as {
              id?: number;
              method?: string;
            };
            sent.push({
              method: String(message.method),
              ...(typeof message.id === 'number' ? { id: message.id } : {}),
            });
            if (typeof message.id !== 'number' || message.method === 'session/prompt') continue;
            let result: Record<string, unknown> = {};
            if (message.method === 'initialize') result = { protocolVersion: 2 };
            else if (message.method === 'session/new')
              result = { sessionId: 'acp-idle', configOptions: [] };
            out.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
          }
        });
        return Promise.resolve({
          pid: 1,
          jobId: 'job-idle',
          stdin,
          stdout: out,
          stderr: new PassThrough(),
          killParent: () => undefined,
          dispose: () => Promise.resolve(),
        });
      },
    },
  };
  const driver = createAcpDriver(
    ctx,
    resources as unknown as Parameters<typeof createAcpDriver>[1],
    { cwd: process.cwd(), idleTimeoutMs },
  );
  driver.apply();
  return {
    driver,
    sent,
    of: (type: string) => emitted.filter((event) => event.type === type),
    emit: (event: string, payload: Record<string, unknown>) => ctx.emit(event, payload),
    writeFromMember: (frame: Record<string, unknown>) => {
      stdout?.write(JSON.stringify(frame) + '\n');
    },
    promptRequestId: () => sent.find((item) => item.method === 'session/prompt')?.id,
  };
}

function command(op: string): Record<string, unknown> {
  return {
    type: 'acp/command',
    pluginId: 'dispatch',
    targetPluginId: 'acp-driver',
    op,
    memberId: 'm',
    sessionId: 's-idle',
    ...(op === 'start' ? { cwd: process.cwd() } : {}),
    ...(op === 'prompt' ? { text: '你好' } : {}),
  };
}

/** 推进假时钟并冲掉异步链，让 driver 的 await / then 走完。 */
async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await vi.advanceTimersByTimeAsync(0);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('ACP 成员静默超时', () => {
  it('等 prompt 期间成员一直没输出：按失败结束并发出 session/cancel', async () => {
    const h = harness(1000);
    h.emit('acp/command', command('start'));
    await advance(0);
    h.emit('acp/command', command('prompt'));
    await advance(0);
    expect(h.sent.some((item) => item.method === 'session/prompt')).toBe(true);

    await advance(1000);

    const fails = h.of('member/attention').filter((event) => event.payload['reason'] === 'aborted');
    expect(fails.length).toBeGreaterThan(0);
    expect(fails.some((event) => String(event.payload['title']).includes('30 分钟没有输出'))).toBe(
      true,
    );
    expect(h.sent.some((item) => item.method === 'session/cancel')).toBe(true);
    await h.driver.dispose();
  });

  it('等 prompt 期间成员不断输出：每次都重新计时，累计超时也不按失败结束', async () => {
    const h = harness(1000);
    h.emit('acp/command', command('start'));
    await advance(0);
    h.emit('acp/command', command('prompt'));
    await advance(0);
    const promptId = h.promptRequestId();
    expect(promptId).toBeDefined();

    // 间隔 700ms 都小于 1000ms，累计已远超 1000ms：只有「每次输出都重置」才不会超时。
    for (let i = 0; i < 3; i += 1) {
      await advance(700);
      h.writeFromMember({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '块' + i },
          },
        },
      });
      await advance(0);
    }
    await advance(700);

    expect(
      h
        .of('member/attention')
        .filter((event) => String(event.payload['title']).includes('30 分钟没有输出')),
    ).toHaveLength(0);
    expect(h.sent.some((item) => item.method === 'session/cancel')).toBe(false);

    // 成员最后正常回这一轮，确认走上正常完成路径。
    h.writeFromMember({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } });
    await advance(0);
    expect(h.of('member/attention').some((event) => event.payload['reason'] === 'completed')).toBe(
      true,
    );
    await h.driver.dispose();
  });
});
