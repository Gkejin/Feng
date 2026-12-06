import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { runtimeAddressPath } from './data-dir';
import { acquireSingleInstance, instanceLockPath } from './single-instance';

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
      `while (!fs.existsSync(${JSON.stringify(barrier)})) {}`,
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
});
