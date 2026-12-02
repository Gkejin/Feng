import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TASK_CENTER_JOURNAL_FILE } from '@feng/contracts';
import { createMcpServer, DISPATCH_BACKEND_DOWN } from './core.mjs';

const made = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function ready(options) {
  const server = createMcpServer(options);
  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't' } },
  });
  await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return server;
}

async function call(server, name, args) {
  const reply = await server.handleMessage({
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  return {
    isError: reply.result.isError,
    value: JSON.parse(reply.result.content[0].text),
  };
}

describe('dispatch_task 连不上风后台', () => {
  it('直写桥下明确报错，不发命令也不写待写文件', async () => {
    const root = mkdtempSync(join(tmpdir(), 'feng-dispatch-offline-'));
    made.push(root);
    const settings = join(root, '设置');
    // 这条桥若被调用就报错：派活连不上后台时根本不该走到直写或待写。
    const sendCommand = vi.fn(() => {
      throw new Error('不该走到直写或待写');
    });
    const server = await ready({
      sendCommand,
      sendDispatch: async () => DISPATCH_BACKEND_DOWN,
    });
    const { isError, value } = await call(server, 'dispatch_task', { title: '甲', text: '乙' });
    expect(isError).toBe(true);
    expect(value).toEqual({ error: '风后台没在跑，派不了：开风或等后台起来再派' });
    expect(sendCommand).not.toHaveBeenCalled();
    expect(existsSync(join(settings, TASK_CENTER_JOURNAL_FILE))).toBe(false);
  });

  it('管道桥下照旧发命令并按回执返回', async () => {
    const taskId = 'pipe-1';
    const commands = [];
    const reply = {
      states: {
        'dispatch/state': {
          state: {
            dispatchRecords: [{ taskId }],
            dispatchFailures: [],
            deferredTaskIds: [],
          },
        },
      },
    };
    const sendCommand = vi.fn(async (command) => {
      commands.push(command);
      return reply;
    });
    // 没给 sendDispatch 时派活照旧走 sendCommand，也就是在线的管道桥。
    const server = await ready({ sendCommand });
    const { isError, value } = await call(server, 'dispatch_task', {
      taskId,
      title: '甲',
      text: '乙',
      memberId: 'm1',
    });
    expect(isError).toBe(false);
    expect(value).toMatchObject({ taskId, status: 'dispatched' });
    expect(sendCommand).toHaveBeenCalledTimes(1);
    expect(commands[0]).toMatchObject({
      pluginId: 'dispatch',
      event: 'dispatch/command',
      payload: { op: 'dispatch', taskId, memberIds: ['m1'] },
    });
  });
});
