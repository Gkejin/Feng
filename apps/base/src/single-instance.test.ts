import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as Fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '@feng/contracts';
import { runtimeAddressPath } from './data-dir';
import { acquireSingleInstance, instanceLockPath, requireInstanceLock } from './single-instance';

// 局部 mock 文件系统：默认走真实实现，只有造错的用例才改实现，用完在 afterEach 里还原。
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>();
  return {
    ...actual,
    renameSync: vi.fn(actual.renameSync),
    mkdirSync: vi.fn(actual.mkdirSync),
  };
});

const tempDirs: string[] = [];

function makeDataRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-single-instance-'));
  tempDirs.push(dir);
  return dir;
}

function writeJsonFile(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value)}\n`, 'utf8');
}

function writeAddress(dataRoot: string, pid: number, port = 41234): void {
  writeJsonFile(runtimeAddressPath(dataRoot), {
    port,
    token: 'a'.repeat(64),
    pid,
    version: '0.0.0-test',
    startedAt: new Date().toISOString(),
  });
}

function writeLock(dataRoot: string, pid: number): void {
  writeJsonFile(instanceLockPath(dataRoot), { pid, startedAt: new Date().toISOString() });
}

function lockPid(dataRoot: string): number | null {
  try {
    const parsed = JSON.parse(readFileSync(instanceLockPath(dataRoot), 'utf8')) as {
      pid?: unknown;
    };
    return typeof parsed.pid === 'number' ? parsed.pid : null;
  } catch {
    return null;
  }
}

/** 拿一个确定已经退出的 pid：起个空进程等它退，它的 pid 此刻一定不是活着的基座。 */
async function exitedPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  const pid = child.pid;
  if (pid === undefined) {
    throw new Error('没拿到子进程 pid');
  }
  await new Promise<void>((resolve) => child.once('exit', () => resolve()));
  return pid;
}

afterEach(() => {
  vi.mocked(renameSync).mockRestore();
  vi.mocked(mkdirSync).mockRestore();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('按数据文件夹的单实例锁', () => {
  it('同一个数据文件夹第二次拿不到锁，交回已有实例的地址', () => {
    const dataRoot = makeDataRoot();
    const first = acquireSingleInstance(dataRoot);
    expect(first.kind).toBe('acquired');
    writeAddress(dataRoot, process.pid);
    const second = acquireSingleInstance(dataRoot);
    expect(second.kind).toBe('busy');
    expect(second.kind === 'busy' ? second.address?.port : undefined).toBe(41234);
    // 第二个没动第一把锁，第一个照旧占着。
    expect(lockPid(dataRoot)).toBe(process.pid);
    if (first.kind === 'acquired') {
      first.release();
    }
    expect(existsSync(instanceLockPath(dataRoot))).toBe(false);
    const third = acquireSingleInstance(dataRoot);
    expect(third.kind).toBe('acquired');
    if (third.kind === 'acquired') {
      third.release();
    }
  });

  it('旧地址文件缺 programRoot：也认这份地址，字段读成空串', () => {
    const dataRoot = makeDataRoot();
    const file = runtimeAddressPath(dataRoot);
    writeAddress(dataRoot, process.pid);
    writeLock(dataRoot, process.pid);
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    delete parsed['programRoot'];
    writeJsonFile(file, parsed);
    const result = acquireSingleInstance(dataRoot);
    expect(result.kind).toBe('busy');
    expect(result.kind === 'busy' ? result.address?.programRoot : undefined).toBe('');
    if (result.kind === 'busy' && result.address !== null) {
      // 其他字段照旧认，别因为多一个字段就把旧实例判成不存在。
      expect(result.address.port).toBe(41234);
    }
  });

  it('锁在但地址文件还没写出来：也算已有实例，地址交回空', () => {
    const dataRoot = makeDataRoot();
    writeLock(dataRoot, process.pid);
    const result = acquireSingleInstance(dataRoot);
    expect(result.kind).toBe('busy');
    expect(result.kind === 'busy' ? result.address : null).toBeNull();
  });

  it('不同数据文件夹各拿各的锁，互不影响', () => {
    const first = acquireSingleInstance(makeDataRoot());
    const second = acquireSingleInstance(makeDataRoot());
    expect(first.kind).toBe('acquired');
    expect(second.kind).toBe('acquired');
    if (first.kind === 'acquired') {
      first.release();
    }
    if (second.kind === 'acquired') {
      second.release();
    }
  });

  it('旧锁和旧地址里的 pid 已经死了：清掉旧的再拿锁，新实例接管', async () => {
    const dataRoot = makeDataRoot();
    const dead = await exitedPid();
    writeLock(dataRoot, dead);
    writeAddress(dataRoot, dead, 1);
    const result = acquireSingleInstance(dataRoot);
    expect(result.kind).toBe('acquired');
    expect(lockPid(dataRoot)).toBe(process.pid);
    // 旧地址跟着清掉，免得别人读到连不上的端口。
    expect(existsSync(runtimeAddressPath(dataRoot))).toBe(false);
    if (result.kind === 'acquired') {
      result.release();
    }
  });

  it('只有死锁没有地址文件时也接管，锁换成当前进程', async () => {
    const dataRoot = makeDataRoot();
    const dead = await exitedPid();
    writeLock(dataRoot, dead);
    expect(existsSync(runtimeAddressPath(dataRoot))).toBe(false);
    const result = acquireSingleInstance(dataRoot);
    expect(result.kind).toBe('acquired');
    expect(lockPid(dataRoot)).toBe(process.pid);
    if (result.kind === 'acquired') {
      result.release();
    }
  });

  it('放锁只删自己的那把，锁已经被别的进程接管时不动它', () => {
    const dataRoot = makeDataRoot();
    const first = acquireSingleInstance(dataRoot);
    expect(first.kind).toBe('acquired');
    writeLock(dataRoot, process.ppid);
    if (first.kind === 'acquired') {
      first.release();
    }
    expect(lockPid(dataRoot)).toBe(process.ppid);
  });

  it('两个几乎同时到达的进程只有一个拿到锁', async () => {
    const dataRoot = makeDataRoot();
    const repo = fileURLToPath(new URL('../../..', import.meta.url));
    const barrier = join(dataRoot, '开跑');
    const script = [
      "const fs = require('node:fs');",
      "const Module = require('node:module');",
      `const { transformSync } = require(${JSON.stringify(join(repo, 'node_modules/esbuild'))});`,
      'const orig = Module._resolveFilename;',
      'Module._resolveFilename = function (req, parent, isMain, opts) {',
      '  try { return orig.call(this, req, parent, isMain, opts); } catch (error) {',
      "    if (!req.startsWith('.') || !parent || typeof parent.filename !== 'string') throw error;",
      "    const base = require('node:path').resolve(require('node:path').dirname(parent.filename), req);",
      "    for (const suffix of ['.ts', require('node:path').sep + 'index.ts']) {",
      '      if (fs.existsSync(base + suffix)) return base + suffix;',
      '    }',
      '    throw error;',
      '  }',
      '};',
      "require.extensions['.ts'] = function (module, filename) {",
      "  const { code } = transformSync(fs.readFileSync(filename, 'utf8'), {",
      "    loader: 'ts', format: 'cjs', target: 'node22', sourcefile: filename,",
      '  });',
      '  module._compile(code, filename);',
      '};',
      `const { acquireSingleInstance } = require(${JSON.stringify(join(repo, 'apps/base/src/single-instance.ts'))});`,
      `const deadline = Date.now() + 10000;`,
      `while (!fs.existsSync(${JSON.stringify(barrier)})) {`,
      `  if (Date.now() > deadline) process.exit(1);`,
      `  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);`,
      `}`,
      `const result = acquireSingleInstance(${JSON.stringify(dataRoot)});`,
      'setTimeout(() => process.stdout.write(result.kind), 300);',
    ].join('\n');
    const scriptFile = join(dataRoot, '抢锁.cjs');
    writeFileSync(scriptFile, script, 'utf8');
    const children = [0, 1].map(() =>
      spawn(process.execPath, [scriptFile], { stdio: ['ignore', 'pipe', 'pipe'] }),
    );
    const outputs = children.map(
      (child) =>
        new Promise<string>((resolve) => {
          const chunks: string[] = [];
          child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk.toString()));
          child.stderr?.on('data', (chunk: Buffer) => chunks.push(chunk.toString()));
          child.once('exit', () => resolve(chunks.join('')));
        }),
    );
    try {
      writeFileSync(barrier, 'go', 'utf8');
      const results = await Promise.all(outputs);
      expect(results.filter((text) => text.includes('acquired'))).toHaveLength(1);
      expect(results.filter((text) => text.includes('busy'))).toHaveLength(1);
      // 赢家放锁之后，同一个数据文件夹可以再拿。
      const again = acquireSingleInstance(dataRoot);
      expect(again.kind).toBe('acquired');
      if (again.kind === 'acquired') {
        again.release();
      }
    } finally {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    }
  }, 30_000);

  it('rename 一直 EPERM 时限次退避后返回失败，不再无限重试', () => {
    const dataRoot = makeDataRoot();
    // 造一把「pid 是我但启动时间对不上」的锁，让流程判为 pid 复用、走接管。
    writeJsonFile(instanceLockPath(dataRoot), {
      pid: process.pid,
      startedAt: new Date().toISOString(),
    });
    vi.mocked(renameSync).mockImplementation(() => {
      const error = new Error('rename denied') as NodeJS.ErrnoException;
      error.code = 'EPERM';
      throw error;
    });
    const result = acquireSingleInstance(dataRoot, {
      // 进程「真实启动时间」远晚于锁里的时刻 → pid 被复用 → 死锁。
      getProcessStartedAt: () => new Date(Date.now() + 60_000).toISOString(),
      sleep: () => undefined, // 不等退避，测试快。
    });
    expect(result.kind).toBe('failed');
    expect(result.kind === 'failed' ? result.reason : '').toContain('接管死锁失败');
    // 最多尝试 5 次就放弃，不是无限重试。
    expect(vi.mocked(renameSync).mock.calls.length).toBe(5);
  });

  it('pid 活着但启动时间不符（pid 被复用）时当死锁接管', () => {
    const dataRoot = makeDataRoot();
    // 当前 pid 活着，但锁里的 startedAt 是很久以前，注入的「真实启动时间」是现在 → 复用。
    writeJsonFile(instanceLockPath(dataRoot), {
      pid: process.pid,
      startedAt: '2020-01-01T00:00:00.000Z',
    });
    const result = acquireSingleInstance(dataRoot, {
      getProcessStartedAt: () => new Date().toISOString(),
    });
    expect(result.kind).toBe('acquired');
    expect(lockPid(dataRoot)).toBe(process.pid);
    if (result.kind === 'acquired') {
      result.release();
    }
  });

  it('数据目录不可写（mkdirSync EACCES）时返回失败结果，不抛异常', () => {
    const dataRoot = makeDataRoot();
    vi.mocked(mkdirSync).mockImplementation(() => {
      const error = new Error('permission denied') as NodeJS.ErrnoException;
      error.code = 'EACCES';
      throw error;
    });
    let result: ReturnType<typeof acquireSingleInstance> | undefined;
    expect(() => {
      result = acquireSingleInstance(dataRoot);
    }).not.toThrow();
    expect(result?.kind).toBe('failed');
    expect(result?.kind === 'failed' ? result.reason : '').toBe('数据目录不可写');
  });

  it('拿锁失败时 requireInstanceLock 抛带原因的 AppError，不当成拿到锁', () => {
    const dataRoot = makeDataRoot();
    vi.mocked(mkdirSync).mockImplementation(() => {
      const error = new Error('permission denied') as NodeJS.ErrnoException;
      error.code = 'EACCES';
      throw error;
    });
    const result = acquireSingleInstance(dataRoot);
    expect(result.kind).toBe('failed');
    // failed 不能被当成拿到锁：函数必须抛错，消息里带上失败原因。
    expect(() => requireInstanceLock(result)).toThrow(AppError);
    if (result.kind === 'failed') {
      expect(() => requireInstanceLock(result)).toThrow(result.reason);
    }
  });

  it('新拿到锁时清掉上一趟硬崩留下的旧地址文件', () => {
    const dataRoot = makeDataRoot();
    // 只有地址文件、没有锁：这一趟直接拿锁，地址文件是上一趟硬崩留下的死地址。
    writeAddress(dataRoot, 424242, 1);
    expect(existsSync(runtimeAddressPath(dataRoot))).toBe(true);
    const result = acquireSingleInstance(dataRoot);
    expect(result.kind).toBe('acquired');
    expect(existsSync(runtimeAddressPath(dataRoot))).toBe(false);
    if (result.kind === 'acquired') {
      result.release();
    }
  });
});
