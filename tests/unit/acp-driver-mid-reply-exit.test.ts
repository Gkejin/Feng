import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';

interface Emitted {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

interface Sent {
  readonly method: string;
  readonly id?: number;
}

/** 假成员：initialize / session/new 照回，session/prompt 故意不回，等测试关掉输出模拟中途退出。 */
function harness() {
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
        stdin.on('data', (chunk: unknown) => {
          buffer += String(chunk);
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (line.trim() === '') continue;
            const message = JSON.parse(line) as { id?: number; method?: string };
            sent.push({
              method: String(message.method),
              ...(typeof message.id === 'number' ? { id: message.id } : {}),
            });
            // 回话请求挂着不答：这样才能验证「成员在想」时进程退出有没有当场播报。
            if (typeof message.id !== 'number' || message.method === 'session/prompt') continue;
            let result: Record<string, unknown> = {};
            if (message.method === 'initialize') result = { protocolVersion: 2 };
            else if (message.method === 'session/new')
              result = { sessionId: 'acp-mid-exit', configOptions: [] };
            out.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
          }
        });
        return Promise.resolve({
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
    { cwd: process.cwd(), idleTimeoutMs: 60_000 },
  );
  driver.apply();
  const attention = () => emitted.filter((event) => event.type === 'member/attention');
  return {
    driver,
    attention,
    aborted: () => attention().filter((event) => event.payload['reason'] === 'aborted'),
    sent,
    promptCount: () => sent.filter((item) => item.method === 'session/prompt').length,
    emit: (event: string, payload: Record<string, unknown>) => ctx.emit(event, payload),
    /** 直接关掉输出侧：成员进程崩溃或被外部结束时，驱动看到的就是这个 close。 */
    closeOutput: () => stdout?.emit('close'),
  };
}

function command(op: string): Record<string, unknown> {
  return {
    type: 'acp/command',
    pluginId: 'dispatch',
    targetPluginId: 'acp-driver',
    op,
    memberId: 'm-mid-exit',
    sessionId: 's-mid-exit',
    ...(op === 'start' ? { cwd: process.cwd() } : {}),
    ...(op === 'prompt' ? { text: '再说一句' } : {}),
  };
}

describe('成员回话中途退出', () => {
  it('当场只播报一次中断；再对这个会话发话能看到成员已退出', async () => {
    const h = harness();
    h.emit('acp/command', command('start'));
    await expect.poll(() => h.sent.some((item) => item.method === 'session/resume')).toBe(true);
    h.emit('acp/command', command('prompt'));
    await expect.poll(() => h.promptCount()).toBe(1);

    h.closeOutput();

    await expect.poll(() => h.aborted().length).toBe(1);
    expect(h.aborted()[0]?.payload['title']).toBe('成员已退出');
    expect(String(h.aborted()[0]?.payload['body'])).toContain('这一轮已中断');
    // 退出原因的异步收尾也要等过：后面排着的那一轮不能再发第二条中断。
    await new Promise<void>((resolve) => setTimeout(resolve, 400));
    expect(h.aborted()).toHaveLength(1);

    const before = h.promptCount();
    h.emit('acp/command', command('prompt'));

    await expect.poll(() => h.aborted().length).toBe(2);
    const failure = h.aborted()[1];
    expect(failure?.payload['title']).toBe('成员已退出');
    expect(String(failure?.payload['body'])).toContain('会话 s-mid-exit 已失效');
    // 已死会话不会再往断掉的管道里发 session/prompt。
    expect(h.promptCount()).toBe(before);
    await h.driver.dispose();
  });
});
