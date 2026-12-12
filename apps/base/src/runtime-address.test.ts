import { spawnSync } from 'node:child_process';
import type * as ChildProcess from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRuntimeAddress } from './handshake';
import { log } from './log';
import { writeRuntimeAddress } from './runtime-address';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcess>();
  return { ...actual, spawnSync: vi.fn(actual.spawnSync) };
});

type SpawnMock = ReturnType<typeof vi.fn>;
const spawnMock = spawnSync as unknown as SpawnMock;
let realSpawn: typeof spawnSync;
let dir = '';

beforeAll(async () => {
  realSpawn = (await vi.importActual<typeof ChildProcess>('node:child_process')).spawnSync;
});

beforeEach(() => {
  spawnMock.mockReset();
  spawnMock.mockImplementation(realSpawn);
});

afterEach(() => {
  vi.restoreAllMocks();
  if (dir !== '') {
    rmSync(dir, { recursive: true, force: true });
    dir = '';
  }
});

describe('运行时地址文件权限', () => {
  it.skipIf(process.platform !== 'win32')('Windows 写完后 icacls 读回只含当前账号', () => {
    dir = mkdtempSync(join(tmpdir(), 'runtime-address-acl-'));
    const file = join(dir, '运行', '基座地址.json');
    const address = buildRuntimeAddress(52134, 'abc123');
    writeRuntimeAddress(file, address);

    const acl = realSpawn('icacls', [file], { encoding: 'utf8' });
    expect(acl.status).toBe(0);
    const output = acl.stdout ?? '';
    expect(output).toContain(userInfo().username);
    const entries = output.match(/:\([^)]*\)/gu) ?? [];
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((entry) => entry === ':(F)')).toBe(true);
    // GitHub 托管 runner 的临时目录带显式的 SYSTEM ACE，icacls 的 inheritance:r 不会删它；
    // 本机自建临时目录没有这层基线，仍要求只剩当前账号一条。
    if (process.env['CI'] !== 'true') {
      expect(output).not.toMatch(/NT AUTHORITY\\SYSTEM|BUILTIN\\Administrators/u);
      expect(entries).toEqual([':(F)']);
    }
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(address);
  });

  it.skipIf(process.platform !== 'win32')('权限命令失败也照样写出文件，只记一行日志', () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => undefined);
    spawnMock.mockImplementation((...args: unknown[]) => {
      if (args[0] === 'icacls') {
        return {
          status: 1,
          stdout: '',
          stderr: '模拟 icacls 失败',
          signal: null,
          error: undefined,
          pid: 0,
        };
      }
      return (realSpawn as unknown as (...realArgs: unknown[]) => unknown)(...args);
    });
    dir = mkdtempSync(join(tmpdir(), 'runtime-address-fail-'));
    const file = join(dir, '运行', '基座地址.json');
    const address = buildRuntimeAddress(52135, 'def456');

    expect(() => writeRuntimeAddress(file, address)).not.toThrow();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(address);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[1])).toContain('模拟 icacls 失败');
  });
});

describe('运行时地址文件写入', () => {
  it('正常写出可解析的完整 JSON', () => {
    dir = mkdtempSync(join(tmpdir(), 'runtime-address-ok-'));
    const file = join(dir, '运行', '基座地址.json');
    const address = buildRuntimeAddress(52137, 'jkl012');
    writeRuntimeAddress(file, address);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(address);
  });
});

describe('运行时地址文件写不出去', () => {
  it('数据目录建不出来时抛带路径和原因的明确错误', () => {
    dir = mkdtempSync(join(tmpdir(), 'runtime-address-unwritable-'));
    const blocker = join(dir, '占位的普通文件');
    writeFileSync(blocker, '不是目录');
    const file = join(blocker, '运行', '基座地址.json');
    const address = buildRuntimeAddress(52136, 'ghi789');

    // 同一路径真实失败一次，拿到系统给的原因，核对报错里确实带了原因。
    let reason = '';
    try {
      mkdirSync(dirname(file), { recursive: true });
    } catch (error: unknown) {
      reason = error instanceof Error ? error.message : String(error);
    }
    expect(reason).not.toBe('');

    let caught: unknown;
    try {
      writeRuntimeAddress(file, address);
    } catch (error: unknown) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain('数据目录不可写');
    expect(message).toContain(file);
    expect(message).toContain(reason);
  });
});
