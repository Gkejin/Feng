import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRuntimeAddress } from './handshake';
import { log } from './log';
import { writeRuntimeAddress } from './runtime-address';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawnSync: vi.fn(actual.spawnSync) };
});

type SpawnMock = ReturnType<typeof vi.fn>;
const spawnMock = spawnSync as unknown as SpawnMock;
let realSpawn: typeof spawnSync;
let dir = '';

beforeAll(async () => {
  realSpawn = (await vi.importActual<typeof import('node:child_process')>('node:child_process'))
    .spawnSync;
});

beforeEach(() => {
  spawnMock.mockReset();
  spawnMock.mockImplementation(realSpawn as unknown as (...args: unknown[]) => unknown);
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
    expect(output).not.toMatch(/NT AUTHORITY\\SYSTEM|BUILTIN\\Administrators/u);
    // icacls 用系统码页输出中文路径，别按文件名找行；直接数权限条目。
    expect(output.match(/:\([^)]*\)/gu) ?? []).toEqual([':(F)']);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(address);
  });

  it.skipIf(process.platform !== 'win32')('权限命令失败也照样写出文件，只记一行日志', () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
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
