import { describe, expect, it } from 'vitest';
import {
  createAcpDriver,
  isDispatchNewSessionId,
  type AcpDriverContext,
  type AcpDriverResources,
} from '../../plugins/acp-driver/driver.mjs';

interface RpcMessage {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
}

interface HarnessOptions {
  /** load/resume 故意不回话，复现 agy 卡在续接那一步。 */
  readonly hangResume?: boolean;
  /** load 回错误，逼驱动继续试 resume。 */
  readonly rejectLoad?: boolean;
}

/** 假 ACP 成员：起了进程、initialize 正常，但 load/resume 可以故意装死。 */
function harness(options: HarnessOptions = {}) {
  const listeners = new Set<(chunk: unknown) => void>();
  const sent: RpcMessage[] = [];
  const emitted: { event: string; payload: Record<string, unknown> }[] = [];
  const stdout = {
    setEncoding(): void {
      /* 字符串 chunk 不需要转码 */
    },
    on(event: string, listener: (chunk: unknown) => void): void {
      if (event === 'data') listeners.add(listener);
    },
  };
  function reply(id: number, result: Record<string, unknown>): void {
    const line = JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n';
    for (const listener of listeners) listener(line);
  }
  const job = {
    stdin: {
      write(text: string): boolean {
        const message = JSON.parse(text) as RpcMessage;
        sent.push(message);
        queueMicrotask(() => {
          if (typeof message.id !== 'number' || typeof message.method !== 'string') return;
          const id = message.id;
          if (message.method === 'initialize') {
            reply(id, { protocolVersion: 1, agentCapabilities: {} });
          } else if (message.method === 'session/load' && options.rejectLoad === true) {
            const line =
              JSON.stringify({
                jsonrpc: '2.0',
                id,
                error: { code: -32602, message: '没有旧会话' },
              }) + '\n';
            for (const listener of listeners) listener(line);
          } else if (message.method === 'session/load' || message.method === 'session/resume') {
            if (options.hangResume === true) return;
            reply(id, { sessionId: 'acp-old', configOptions: [] });
          } else if (message.method === 'session/new') {
            reply(id, { sessionId: 'acp-fresh', configOptions: [] });
          } else if (message.method === 'session/prompt') {
            reply(id, { stopReason: 'end_turn' });
          } else {
            reply(id, {});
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
      /* 假作业没有真实进程 */
    },
  };
  const resources: AcpDriverResources = {
    job: { spawn: () => Promise.resolve(job) },
  };
  const ctx: AcpDriverContext = {
    emit(event: string, payload: Record<string, unknown>): void {
      emitted.push({ event, payload });
    },
    on() {
      return {
        dispose(): void {
          /* 假上下文不需要释放监听 */
        },
      };
    },
  };
  const driver = createAcpDriver(ctx, resources, { cwd: process.cwd() });
  return {
    driver,
    sent,
    methods: () => sent.map((item) => item.method),
    running: () =>
      emitted.some((item) => item.event === 'acp/state' && item.payload['status'] === 'running'),
  };
}

describe('派活新会话不走续接：load/resume 不回话也能建会话收到题', () => {
  it('m9-mcp 派活号认得出是派活新会话', () => {
    expect(isDispatchNewSessionId('m9-mcp-63832-1796408126050')).toBe(true);
    expect(isDispatchNewSessionId('center-task-1-antigravity-m9abc12')).toBe(true);
    expect(isDispatchNewSessionId('gs-42')).toBe(false);
    expect(isDispatchNewSessionId('antigravity@未命名')).toBe(false);
  });

  it('假成员 load/resume 装死：派活新会话直接 session/new，会话起来并收到题', async () => {
    const h = harness({ hangResume: true });
    await h.driver.handle({
      op: 'start',
      memberId: 'antigravity',
      sessionId: 'm9-mcp-63832-1796408126050',
      createNewSession: true,
    });

    expect(h.methods()).not.toContain('session/load');
    expect(h.methods()).not.toContain('session/resume');
    expect(h.methods()).toContain('session/new');
    expect(h.running()).toBe(true);

    await h.driver.handle({
      op: 'prompt',
      memberId: 'antigravity',
      sessionId: 'm9-mcp-63832-1796408126050',
      text: '把本周做完的列出来',
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    const prompt = h.sent.find((item) => item.method === 'session/prompt');
    expect(prompt).toBeDefined();
    expect(JSON.stringify(prompt?.params)).toContain('把本周做完的列出来');
    await h.driver.dispose();
  });

  it('没带新会话标志的派活号也不续接：load/resume 装死仍直接建会话', async () => {
    const h = harness({ hangResume: true });
    await h.driver.handle({
      op: 'start',
      memberId: 'antigravity',
      sessionId: 'm9-mcp-63832-1796408126051',
    });
    expect(h.methods()).not.toContain('session/load');
    expect(h.methods()).not.toContain('session/resume');
    expect(h.methods()).toContain('session/new');
    expect(h.running()).toBe(true);
    await h.driver.dispose();
  });

  it('真要续接的普通会话号仍先 load/resume，识别没放宽到所有会话', async () => {
    const h = harness({ rejectLoad: true });
    await h.driver.handle({ op: 'start', memberId: 'antigravity', sessionId: 'gs-resume-42' });
    expect(h.methods()).toContain('session/load');
    expect(h.methods()).toContain('session/resume');
    // load 失败后 resume 成功：真续接直接接上旧会话，不另起新的。
    expect(h.methods()).not.toContain('session/new');
    await h.driver.dispose();
  });
});
