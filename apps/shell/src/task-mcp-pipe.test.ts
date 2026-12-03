import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveTaskMcpPipePath, TASK_MCP_PIPE_ENV } from '@feng/contracts';
import { currentTaskMcpPipePath } from './task-mcp-pipe';

const DATA_DIR_ENV = 'FENG_DATA_DIR';
const savedDataDir = process.env[DATA_DIR_ENV];
const savedPipe = process.env[TASK_MCP_PIPE_ENV];

// 每例都从干净环境起，跑完还原；外面（端到端）设的值不串进单测。
beforeEach(() => {
  delete process.env[DATA_DIR_ENV];
  delete process.env[TASK_MCP_PIPE_ENV];
});

afterEach(() => {
  if (savedDataDir === undefined) delete process.env[DATA_DIR_ENV];
  else process.env[DATA_DIR_ENV] = savedDataDir;
  if (savedPipe === undefined) delete process.env[TASK_MCP_PIPE_ENV];
  else process.env[TASK_MCP_PIPE_ENV] = savedPipe;
});

const IDENTITY = `${hostname()}\\${userInfo().username}`;

describe('currentTaskMcpPipePath', () => {
  it('不同数据文件夹得到不同管道名', async () => {
    const first = await currentTaskMcpPipePath('D:\\数据甲');
    const second = await currentTaskMcpPipePath('D:\\数据乙');
    expect(first).not.toBe(second);
  });

  it('同一个数据文件夹得到同一个管道名', async () => {
    expect(await currentTaskMcpPipePath('D:\\数据')).toBe(await currentTaskMcpPipePath('D:\\数据'));
  });

  it('显式传入的数据文件夹优先于 FENG_DATA_DIR', async () => {
    process.env[DATA_DIR_ENV] = 'D:\\环境变量的数据';
    const withEnv = await currentTaskMcpPipePath('D:\\传进来的数据');
    delete process.env[DATA_DIR_ENV];
    const withoutEnv = await currentTaskMcpPipePath('D:\\传进来的数据');
    expect(withEnv).toBe(withoutEnv);
    expect(withEnv).not.toBe(await currentTaskMcpPipePath('D:\\环境变量的数据'));
  });

  it('没传数据文件夹时用 FENG_DATA_DIR', async () => {
    process.env[DATA_DIR_ENV] = 'D:\\环境变量的数据';
    expect(await currentTaskMcpPipePath()).toBe(await currentTaskMcpPipePath('D:\\环境变量的数据'));
  });

  it('FENG_DATA_DIR 两边的空格去掉再算', async () => {
    process.env[DATA_DIR_ENV] = '  D:\\环境变量的数据  ';
    expect(await currentTaskMcpPipePath()).toBe(await currentTaskMcpPipePath('D:\\环境变量的数据'));
  });

  it('FENG_DATA_DIR 是空串或全空格时当没设，按主机和用户算老管道名', async () => {
    const noRoot = await currentTaskMcpPipePath();
    expect(noRoot).toBe(resolveTaskMcpPipePath(undefined, IDENTITY));
    for (const value of ['', '   ']) {
      process.env[DATA_DIR_ENV] = value;
      expect(await currentTaskMcpPipePath()).toBe(noRoot);
    }
    expect(noRoot).not.toBe(await currentTaskMcpPipePath('D:\\数据'));
  });

  it('FENG_MCP_PIPE 给了就用它，压过数据文件夹', async () => {
    const override = '\\\\.\\pipe\\feng-shell-test';
    process.env[TASK_MCP_PIPE_ENV] = override;
    expect(await currentTaskMcpPipePath('D:\\数据')).toBe(override);
    expect(await currentTaskMcpPipePath()).toBe(override);
  });

  it('数据文件夹里有基座地址文件时照它记的管道连，环境变量仍然最优先', async () => {
    const root = mkdtempSync(join(tmpdir(), 'feng-shell-pipe-'));
    try {
      mkdirSync(join(root, '运行'), { recursive: true });
      const pipe = '\\\\.\\pipe\\from-address-file';
      writeFileSync(
        join(root, '运行', '基座地址.json'),
        JSON.stringify({
          port: 1234,
          token: 'test-token',
          pid: process.pid,
          version: '0.0.0',
          startedAt: new Date().toISOString(),
          pipe,
        }),
        'utf8',
      );
      expect(await currentTaskMcpPipePath(root)).toBe(pipe);
      process.env[TASK_MCP_PIPE_ENV] = '\\\\.\\pipe\\override';
      expect(await currentTaskMcpPipePath(root)).toBe('\\\\.\\pipe\\override');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
