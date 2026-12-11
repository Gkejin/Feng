import { describe, expect, it } from 'vitest';
import { createAcpDriver } from './driver.mjs';
import type { AcpDriverContext, AcpDriverResources } from './driver.mjs';

const QUOTA = '⚠ Individual quota reached. Resets in 49h11m18s.';

interface Emitted {
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

function createHarness() {
  const emitted: Emitted[] = [];
  const listeners = new Set<(chunk: unknown) => void>();
  let resolveDone: (() => void) | null = null;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  function emitLine(line: string): void {
    for (const listener of listeners) listener(`${line}\n`);
  }
  const stdout = {
    setEncoding(): void {
      // 字符串 chunk 不需要转码。
    },
    on(event: string, listener: (chunk: unknown) => void): void {
      if (event === 'data') listeners.add(listener);
    },
  };
  const job = {
    stdin: {
      write(text: string): boolean {
        const message = JSON.parse(text) as { id?: number; method?: string };
        queueMicrotask(() => {
          if (typeof message.id !== 'number' || typeof message.method !== 'string') return;
          const id = message.id;
          if (message.method === 'initialize') {
            emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 2 } }));
          } else if (message.method === 'session/new') {
            emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 's1' } }));
          } else if (message.method === 'session/prompt') {
            // 额度提示走 member/update（kind=message），完成帧正文固定「第 N 轮完成。」。
            emitLine(
              JSON.stringify({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: 's1',
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: [{ type: 'text', text: QUOTA }],
                  },
                },
              }),
            );
            emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } }));
          } else if (message.method === 'session/close') {
            emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: {} }));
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
      spawn() {
        return Promise.resolve(job);
      },
    },
  } as unknown as AcpDriverResources;
  const ctx: AcpDriverContext = {
    emit(event, payload): void {
      emitted.push({ event, payload });
      if (event === 'member/attention' && payload['reason'] === 'completed') resolveDone?.();
    },
    on() {
      return {
        dispose(): void {
          // 没有监听要撤。
        },
      };
    },
  };
  return { ctx, resources, emitted, done };
}

describe('成员驱动的完成帧带本轮末句', () => {
  it('先收到额度原文那条 kind=message，完成帧的 lastReply 就是它', async () => {
    const h = createHarness();
    const driver = createAcpDriver(h.ctx, h.resources);
    try {
      await driver.handle({
        op: 'prompt',
        sessionId: 's1',
        memberId: 'antigravity',
        text: '审查改动',
      });
      await Promise.race([
        h.done,
        new Promise((_, reject) => setTimeout(() => reject(new Error('没等到完成帧')), 2000)),
      ]);
      const completed = h.emitted.filter(
        (item) => item.event === 'member/attention' && item.payload['reason'] === 'completed',
      );
      expect(completed).toHaveLength(1);
      expect(completed[0]?.payload['body']).toBe('第 1 轮完成。');
      expect(completed[0]?.payload['lastReply']).toBe(QUOTA);
    } finally {
      await driver.dispose();
    }
  });
});
