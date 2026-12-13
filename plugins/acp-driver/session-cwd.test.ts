import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { createAcpDriver, defaultSessionCwd } from './driver.mjs';
import type { AcpDriverContext, AcpDriverResources } from './driver.mjs';

interface SpawnCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: { cwd: string; env: Record<string, string | undefined> };
}

interface Harness {
  readonly spawnCalls: SpawnCall[];
  readonly ctx: AcpDriverContext;
  readonly resources: AcpDriverResources;
}

/** 假成员作业：只回 initialize 与 session/new，够拉起一条会话看拉起参数。 */
function createHarness(): Harness {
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
            emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 'cwd-session' } }));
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
  const ctx: AcpDriverContext = {
    emit(): void {
      // 这条用例不看事件。
    },
    on() {
      return {
        dispose(): void {
          // 没有监听要撤。
        },
      };
    },
  };
  return { spawnCalls, ctx, resources };
}

describe('默认会话工作目录', () => {
  it('有数据文件夹就用数据文件夹，否则用系统临时目录，不用 process.cwd()', () => {
    expect(defaultSessionCwd('/data/feng')).toBe('/data/feng');
    expect(defaultSessionCwd('  ')).toBe(tmpdir());
    expect(defaultSessionCwd(undefined)).toBe(tmpdir());
    expect(defaultSessionCwd(null)).toBe(tmpdir());
  });

  it('拉起成员进程时工作目录不在风的「程序」文件夹里', async () => {
    const harness = createHarness();
    const driver = createAcpDriver(harness.ctx, harness.resources);
    try {
      await driver.handle({ op: 'start' });
      expect(harness.spawnCalls).toHaveLength(1);
      const cwd = harness.spawnCalls[0]?.options.cwd ?? '';
      expect(cwd).toBe(tmpdir());
      // 宿主跑在「程序」文件夹里，process.cwd() 就是那个目录；成员进程不能站在那儿。
      expect(cwd).not.toBe(process.cwd());
      expect(cwd.includes('程序')).toBe(false);
    } finally {
      await driver.dispose();
    }
  });
});
