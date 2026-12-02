// 风会话里跑的 bash 子命令不继承风自己的数据文件夹和任务中心管道：
// 继承了，会话里跑的测试、脚本就会连上用户真数据文件夹，甚至把地址文件写进去占住它。
import { delimiter } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getBinDir } from '../config.ts';
import { getShellEnv } from './shell.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('bash 子命令的环境变量', () => {
  it('不带风自己的 FENG_DATA_DIR、FENG_MCP_PIPE，风进程自己的照旧留着', () => {
    vi.stubEnv('FENG_DATA_DIR', 'D:/假数据');
    vi.stubEnv('FENG_MCP_PIPE', '假的管道');
    vi.stubEnv('FENG_TEST_MARKER', '带下去');

    const env = getShellEnv();

    // 删键而不是置空：子命令拿到的该是「没设过」。
    expect('FENG_DATA_DIR' in env).toBe(false);
    expect('FENG_MCP_PIPE' in env).toBe(false);
    // 风命令行自己照旧用这两个变量，只改交给子命令的那一份。
    expect(process.env['FENG_DATA_DIR']).toBe('D:/假数据');
    expect(process.env['FENG_MCP_PIPE']).toBe('假的管道');
    // 别的变量照旧带下去。
    expect(env['FENG_TEST_MARKER']).toBe('带下去');
  });

  it('风的 bin 目录照旧在 PATH 里', () => {
    const binDir = getBinDir();
    const env = getShellEnv();
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
    expect((env[pathKey] ?? '').split(delimiter)).toContain(binDir);
  });
});
