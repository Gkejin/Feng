import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  clientTaskMcpPipePath,
  dataRootFingerprint,
  resolveTaskMcpPipePath,
  taskMcpPipeNameForDataRoot,
} from './task-mcp-pipe.js';
import { taskMcpPipeName } from './mcp-bridge.js';

const IDENTITY = 'HOST\\user';

describe('任务中心管道名按数据文件夹隔离', () => {
  it('两个不同的数据文件夹得到不同的管道名', () => {
    const first = taskMcpPipeNameForDataRoot(IDENTITY, 'D:\\数据甲');
    const second = taskMcpPipeNameForDataRoot(IDENTITY, 'D:\\数据乙');
    expect(first).not.toBe(second);
  });

  it('同一个数据文件夹得到同一个管道名', () => {
    expect(taskMcpPipeNameForDataRoot(IDENTITY, 'D:\\数据')).toBe(
      taskMcpPipeNameForDataRoot(IDENTITY, 'D:\\数据'),
    );
  });

  it('同一个文件夹写成斜杠或反斜杠，还是同一条管道', () => {
    expect(taskMcpPipeNameForDataRoot(IDENTITY, 'D:\\数据')).toBe(
      taskMcpPipeNameForDataRoot(IDENTITY, 'D:/数据'),
    );
  });

  it.runIf(process.platform === 'win32')('Windows 上盘符大小写不同，也是同一条管道', () => {
    expect(taskMcpPipeNameForDataRoot(IDENTITY, 'D:\\数据')).toBe(
      taskMcpPipeNameForDataRoot(IDENTITY, 'd:\\数据'),
    );
  });

  it('数据文件夹的指纹：同一个文件夹一样，不同文件夹不同', () => {
    expect(dataRootFingerprint('D:\\数据')).toBe(dataRootFingerprint('D:\\数据'));
    expect(dataRootFingerprint('D:\\数据甲')).not.toBe(dataRootFingerprint('D:\\数据乙'));
  });

  it('给了 FENG_MCP_PIPE 就用它，不按数据文件夹算', () => {
    expect(resolveTaskMcpPipePath('\\\\.\\pipe\\feng-e2e-专用', IDENTITY, 'D:\\数据')).toBe(
      '\\\\.\\pipe\\feng-e2e-专用',
    );
  });

  it('不知道数据文件夹时退回老名字：主机和用户算一条', () => {
    expect(resolveTaskMcpPipePath(undefined, IDENTITY)).toBe(
      resolveTaskMcpPipePath(undefined, IDENTITY),
    );
    expect(resolveTaskMcpPipePath(undefined, IDENTITY)).not.toBe(
      resolveTaskMcpPipePath(undefined, IDENTITY, 'D:\\数据'),
    );
  });

  it('地址文件里有 pipe 时客户端用它，FENG_MCP_PIPE 仍然最优先', async () => {
    const root = mkdtempSync(join(tmpdir(), 'feng-pipe-address-'));
    try {
      mkdirSync(join(root, '运行'), { recursive: true });
      const pipe = 'pipe-from-address';
      writeFileSync(
        join(root, '运行', '基座地址.json'),
        JSON.stringify({
          port: 1234,
          token: 'abc',
          pid: process.pid,
          version: '0.0.0',
          startedAt: new Date().toISOString(),
          pipe,
        }),
        'utf8',
      );
      expect(await clientTaskMcpPipePath(undefined, IDENTITY, root)).toBe(pipe);
      expect(await clientTaskMcpPipePath('pipe-override', IDENTITY, root)).toBe('pipe-override');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('地址文件里 pid 已死时不采信它的 pipe，退回按身份算的管道名', async () => {
    const root = mkdtempSync(join(tmpdir(), 'feng-pipe-dead-pid-'));
    try {
      mkdirSync(join(root, '运行'), { recursive: true });
      writeFileSync(
        join(root, '运行', '基座地址.json'),
        JSON.stringify({
          port: 1234,
          token: '旧令牌',
          pid: 99999999,
          version: '0.0.0',
          startedAt: new Date().toISOString(),
          pipe: 'pipe-from-dead-base',
        }),
        'utf8',
      );
      expect(await clientTaskMcpPipePath(undefined, IDENTITY, root)).toBe(
        taskMcpPipeName(IDENTITY),
      );
      expect(await clientTaskMcpPipePath(undefined, IDENTITY, root)).not.toBe(
        taskMcpPipeNameForDataRoot(IDENTITY, root),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('地址文件里 pid 活着时用地址文件里的 pipe', async () => {
    const root = mkdtempSync(join(tmpdir(), 'feng-pipe-live-pid-'));
    try {
      mkdirSync(join(root, '运行'), { recursive: true });
      const pipe = 'pipe-from-live-base';
      writeFileSync(
        join(root, '运行', '基座地址.json'),
        JSON.stringify({
          port: 1234,
          token: 'abc',
          pid: process.pid,
          version: '0.0.0',
          startedAt: new Date().toISOString(),
          pipe,
        }),
        'utf8',
      );
      expect(await clientTaskMcpPipePath(undefined, IDENTITY, root)).toBe(pipe);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
