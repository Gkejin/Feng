import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';
import type { AcpDriverJob } from '../../plugins/acp-driver/driver.mjs';

interface Emitted {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

/** 驱动的 stdout 只用 setEncoding/on；EventEmitter 能在用例里精确控制何时来一行、何时断开。 */
class FakeStdout extends EventEmitter {
  setEncoding(): void {
    // 假管道不用真设编码。
  }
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
  const writes: string[] = [];
  const stdout = new FakeStdout();
  const job: AcpDriverJob = {
    stdin: {
      write(text: string) {
        writes.push(text);
        return true;
      },
    },
    stdout,
    dispose: () => Promise.resolve(),
    killParent: () => undefined,
  };
  const resources = {
    job: {
      spawn: (): Promise<AcpDriverJob> => Promise.resolve(job),
    },
  };
  const driver = createAcpDriver(ctx, resources, { cwd: process.cwd() });
  driver.apply();
  return {
    driver,
    writes,
    stdout,
    attention: () => emitted.filter((event) => event.type === 'member/attention'),
    emit: (event: string, payload: Record<string, unknown>) => ctx.emit(event, payload),
  };
}

function startCommand(memberId: string): Record<string, unknown> {
  return {
    type: 'acp/command',
    pluginId: 'dispatch',
    targetPluginId: 'acp-driver',
    op: 'start',
    memberId,
    sessionId: 'sess-stdout',
    cwd: process.cwd(),
  };
}

/** 写出去的 JSON-RPC 行里某个 method 的请求编号。 */
function requestId(writes: readonly string[], method: string): number | undefined {
  for (const raw of writes) {
    try {
      const message = JSON.parse(raw) as { id?: unknown; method?: unknown };
      if (message.method === method && typeof message.id === 'number') {
        return message.id;
      }
    } catch {
      // 驱动自己写出去的都是 JSON，忽略极端情况。
    }
  }
  return undefined;
}

/** initialize 之后必再发一条 session/* 请求；看到它就说明答复被认领了。 */
function sessionRequestSeen(writes: readonly string[]): boolean {
  return writes.some((raw) => {
    try {
      const message = JSON.parse(raw) as { method?: unknown };
      return typeof message.method === 'string' && message.method.startsWith('session/');
    } catch {
      return false;
    }
  });
}

describe('成员 stdout 的解析', () => {
  it('非 JSON 行发提醒，正在等的请求不受影响', async () => {
    const { driver, writes, stdout, attention, emit } = harness();
    emit('acp/command', startCommand('member-stdout'));

    await expect
      .poll(() => requestId(writes, 'initialize') !== undefined, { timeout: 5000 })
      .toBe(true);
    const id = requestId(writes, 'initialize')!;

    const badLine = '成员吐的一行普通文字，不是 JSON';
    stdout.emit('data', badLine + '\n');

    await expect.poll(() => attention().length, { timeout: 5000 }).toBe(1);
    const event = attention()[0];
    expect(event?.payload['memberId']).toBe('member-stdout');
    expect(String(event?.payload['body'])).toContain(badLine.slice(0, 200));

    // 那行噪声没把在等的 initialize 判死：合法答复照样把会话往前推。
    stdout.emit(
      'data',
      JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } }) + '\n',
    );
    await expect.poll(() => sessionRequestSeen(writes), { timeout: 5000 }).toBe(true);

    await driver.dispose();
  });

  it('stdout 关闭时没换行的最后一行响应照样解析', async () => {
    const { driver, writes, stdout, attention, emit } = harness();
    emit('acp/command', startCommand('member-lastline'));

    await expect
      .poll(() => requestId(writes, 'initialize') !== undefined, { timeout: 5000 })
      .toBe(true);
    const id = requestId(writes, 'initialize')!;

    // 成员没写换行就断了 stdout：这行留在缓冲里，close 时照样要解析。
    stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } }));
    stdout.emit('close');

    // 旧行为不解析这行，会把还在等的 initialize 以「stdout 已关闭」拒掉并冒出失败提醒；
    // 新行为先认领这行答复，pending 里已没有它，就不该再出现这条拒绝。
    await new Promise((resolve) => setTimeout(resolve, 500));
    const rejectedByClose = attention().some((event) =>
      String(event.payload['body']).includes('stdout 已关闭'),
    );
    expect(rejectedByClose).toBe(false);

    await driver.dispose();
  });
});
