import { describe, expect, it } from 'vitest';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';
import type { AcpDriverContext, AcpDriverResources } from '../../plugins/acp-driver/driver.mjs';

const GROUPS_SESSION_DELETED_EVENT = 'groups/session-deleted';
const MEMBER_UPDATE_EVENT = 'member/update';

interface Written {
  readonly method?: string;
}

function deletedEvent(sessionId: string): Record<string, unknown> {
  return {
    type: GROUPS_SESSION_DELETED_EVENT,
    pluginId: 'groups',
    sessionId,
    memberIds: ['m-del'],
  };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

/** 假成员作业：回 initialize/session/new，记下写进 stdin 的每条 JSON-RPC，能手动注入 session/update。 */
function createHarness() {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const events: { readonly type: string; readonly payload: Record<string, unknown> }[] = [];
  const writes: Written[] = [];
  const stdoutListeners = new Set<(chunk: unknown) => void>();
  let killed = 0;
  let disposed = 0;

  function replyLine(line: string): void {
    for (const listener of stdoutListeners) listener(`${line}\n`);
  }

  const job = {
    stdin: {
      write(text: string): boolean {
        let message: Written & { readonly id?: number };
        try {
          message = JSON.parse(text) as Written & { readonly id?: number };
        } catch {
          return true;
        }
        writes.push(message);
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
            replyLine(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 'acp-del' } }));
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
      killed += 1;
    },
    dispose(): Promise<void> {
      disposed += 1;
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
    on(event, listener) {
      const set = listeners.get(event) ?? new Set<(payload: unknown) => void>();
      set.add(listener);
      listeners.set(event, set);
      return { dispose: () => set.delete(listener) };
    },
  };

  async function emit(event: string, payload: unknown): Promise<void> {
    for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    // 删除处理是异步的（取消、等进程退出），等它落地再看结果。
    await tick();
    await tick();
  }

  function injectUpdate(text: string): void {
    replyLine(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          update: { sessionUpdate: 'agent_message_chunk', content: [{ type: 'text', text }] },
        },
      }),
    );
  }

  return {
    ctx,
    resources,
    writes,
    emit,
    injectUpdate,
    killed: () => killed,
    disposed: () => disposed,
    memberUpdates: (sessionId: string) =>
      events.filter(
        (event) => event.type === MEMBER_UPDATE_EVENT && event.payload['sessionId'] === sessionId,
      ),
  };
}

describe('删会话先停掉这个会话下在跑的成员', () => {
  it('删除时在跑的成员收到 session/cancel、进程被结束，之后不再有该会话的 member/update', async () => {
    const harness = createHarness();
    const driver = createAcpDriver(harness.ctx, harness.resources, { cwd: process.cwd() });
    driver.apply();
    try {
      await driver.handle({ op: 'start', memberId: 'm-del', sessionId: 'sess-del' });

      // 在跑时注入一条成员更新，确认这条会话的 member/update 投影正常。
      harness.injectUpdate('还在跑');
      await tick();
      const before = harness.memberUpdates('sess-del').length;
      expect(before).toBeGreaterThan(0);
      expect(harness.writes.some((write) => write.method === 'session/cancel')).toBe(false);

      await harness.emit(GROUPS_SESSION_DELETED_EVENT, deletedEvent('sess-del'));

      // 成员先被取消，再结束进程。
      expect(harness.writes.some((write) => write.method === 'session/cancel')).toBe(true);
      expect(harness.killed()).toBeGreaterThan(0);
      expect(harness.disposed()).toBeGreaterThan(0);

      // 删完之后迟到的 session/update 不再投影成该会话的 member/update。
      harness.injectUpdate('迟到的一条');
      await tick();
      expect(harness.memberUpdates('sess-del')).toHaveLength(before);
    } finally {
      await driver.dispose();
    }
  });
});
