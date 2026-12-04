import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';
import type { AcpDriverContext, AcpDriverResources } from '../../plugins/acp-driver/driver.mjs';

const GROUPS_SESSION_DELETED_EVENT = 'groups/session-deleted';

interface SpawnCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: { cwd: string; env: Record<string, string | undefined> };
}

interface Harness {
  readonly dataDir: string;
  readonly spawnCalls: SpawnCall[];
  readonly ctx: AcpDriverContext;
  readonly resources: AcpDriverResources;
  emit(event: string, payload: unknown): Promise<void>;
}

const roots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'feng-session-dir-'));
  roots.push(root);
  return root;
}

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** 假成员作业：只回 initialize、session/new（带会话号时先走 resume/load）与 session/close，够拉起一条会话看拉起参数。 */
function createHarness(): Harness {
  const root = makeRoot();
  const dataDir = join(root, '数据');
  const spawnCalls: SpawnCall[] = [];
  const listeners = new Set<(chunk: unknown) => void>();
  function emitLine(line: string): void {
    for (const listener of listeners) listener(`${line}\n`);
  }
  const stdout = {
    setEncoding(): void {
      // 字符串 chunk 不需要转码。
    },
    on(event: string, listener: (chunk: unknown) => void): void {
      if (event === 'data') {
        listeners.add(listener);
      }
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
          } else if (
            message.method === 'session/new' ||
            message.method === 'session/resume' ||
            message.method === 'session/load'
          ) {
            emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 'acp-session' } }));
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
      spawn(
        command: string,
        args: readonly string[],
        options: { cwd: string; env: Record<string, string | undefined> },
      ) {
        spawnCalls.push({ command, args, options });
        return Promise.resolve(job);
      },
    },
  } as unknown as AcpDriverResources;
  // 受限文件接口按基座那份的用法给：只放行数据文件夹，够驱动建目录、删目录。
  const scopedFs = {
    list(path: string): Promise<string[]> {
      return Promise.resolve([path]);
    },
    async mkdir(path: string, options?: { readonly recursive?: boolean }): Promise<void> {
      await mkdir(path, { recursive: options?.recursive ?? true });
    },
    async remove(
      path: string,
      options?: { readonly recursive?: boolean; readonly force?: boolean },
    ): Promise<void> {
      await rm(path, { recursive: options?.recursive ?? true, force: options?.force ?? false });
    },
    exists(path: string): Promise<boolean> {
      return Promise.resolve(existsSync(path));
    },
  };
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  const ctx: AcpDriverContext = {
    emit(): void {
      // 这条用例不看事件。
    },
    on(event: string, listener: (payload: unknown) => void) {
      const set = handlers.get(event) ?? new Set<(payload: unknown) => void>();
      set.add(listener);
      handlers.set(event, set);
      return {
        dispose(): void {
          set.delete(listener);
        },
      };
    },
    fs() {
      return scopedFs;
    },
  };
  async function emit(event: string, payload: unknown): Promise<void> {
    for (const listener of handlers.get(event) ?? []) listener(payload);
    // 处理是异步的，等它把目录删完再看结果。
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return { dataDir, spawnCalls, ctx, resources, emit };
}

function sessionDirOf(dataDir: string, sessionId: string): string {
  const safe = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(sessionId)
    ? sessionId
    : `h-${createHash('sha256').update(sessionId, 'utf8').digest('hex').slice(0, 40)}`;
  return join(dataDir, '会话', safe);
}

function deletedEvent(sessionId: string): Record<string, unknown> {
  return {
    type: GROUPS_SESSION_DELETED_EVENT,
    pluginId: 'groups',
    sessionId,
    memberIds: ['fake-member'],
  };
}

describe('会话独立工作目录', () => {
  it('没显式给 cwd 的会话站在 数据/会话/<会话编号>，起会话前就建好目录', async () => {
    const harness = createHarness();
    const driver = createAcpDriver(harness.ctx, harness.resources, { dataDir: harness.dataDir });
    try {
      await driver.handle({ op: 'start', sessionId: 'sess-safe-1' });
      const expected = sessionDirOf(harness.dataDir, 'sess-safe-1');
      expect(harness.spawnCalls[0]?.options.cwd).toBe(expected);
      expect(existsSync(expected)).toBe(true);
    } finally {
      await driver.dispose();
    }
  });

  it('会话编号里有不安全字符时按 h-<sha256 前 40 位> 落目录', async () => {
    const harness = createHarness();
    const driver = createAcpDriver(harness.ctx, harness.resources, { dataDir: harness.dataDir });
    try {
      await driver.handle({ op: 'start', sessionId: '群/会话:1' });
      const expected = sessionDirOf(harness.dataDir, '群/会话:1');
      expect(expected.startsWith(join(harness.dataDir, '会话', 'h-'))).toBe(true);
      expect(harness.spawnCalls[0]?.options.cwd).toBe(expected);
      expect(existsSync(expected)).toBe(true);
    } finally {
      await driver.dispose();
    }
  });

  it('界面或任务显式给了 cwd 的照旧用显式的，不在 数据/会话 下另建目录', async () => {
    const harness = createHarness();
    const explicit = join(makeRoot(), '显式目录');
    mkdirSync(explicit, { recursive: true });
    const driver = createAcpDriver(harness.ctx, harness.resources, { dataDir: harness.dataDir });
    try {
      await driver.handle({ op: 'start', sessionId: 'sess-explicit', cwd: explicit });
      expect(harness.spawnCalls[0]?.options.cwd).toBe(explicit);
      expect(existsSync(sessionDirOf(harness.dataDir, 'sess-explicit'))).toBe(false);
    } finally {
      await driver.dispose();
    }
  });

  it('会话已删事件到了就把 数据/会话/<会话编号> 整个删掉，不在也不报错', async () => {
    const harness = createHarness();
    const driver = createAcpDriver(harness.ctx, harness.resources, { dataDir: harness.dataDir });
    driver.apply();
    try {
      await driver.handle({ op: 'start', sessionId: 'sess-deleted' });
      const dir = sessionDirOf(harness.dataDir, 'sess-deleted');
      mkdirSync(join(dir, '临时'), { recursive: true });
      expect(existsSync(dir)).toBe(true);
      await harness.emit(GROUPS_SESSION_DELETED_EVENT, deletedEvent('sess-deleted'));
      expect(existsSync(dir)).toBe(false);
      // 再来一次（目录已经不在了）、以及从没起过的会话，都不该炸。
      await harness.emit(GROUPS_SESSION_DELETED_EVENT, deletedEvent('sess-deleted'));
      await harness.emit(GROUPS_SESSION_DELETED_EVENT, deletedEvent('sess-never-started'));
      await harness.emit(GROUPS_SESSION_DELETED_EVENT, { sessionId: 'sess-deleted' });
      expect(existsSync(dir)).toBe(false);
    } finally {
      await driver.dispose();
    }
  });

  it('显式给了 cwd 的会话，删会话时不删那份目录', async () => {
    const harness = createHarness();
    const explicit = join(makeRoot(), '显式目录');
    mkdirSync(explicit, { recursive: true });
    const driver = createAcpDriver(harness.ctx, harness.resources, { dataDir: harness.dataDir });
    driver.apply();
    try {
      await driver.handle({ op: 'start', sessionId: 'sess-explicit-deleted', cwd: explicit });
      await harness.emit(GROUPS_SESSION_DELETED_EVENT, deletedEvent('sess-explicit-deleted'));
      expect(existsSync(explicit)).toBe(true);
    } finally {
      await driver.dispose();
    }
  });
});
