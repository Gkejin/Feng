/* global process, setTimeout, clearTimeout, URL */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  TASK_CENTER_JOURNAL_FILE,
  TASK_MCP_PROTOCOL,
  taskMcpPipeNameForDataRoot,
} from '@feng/contracts';

const SERVER = fileURLToPath(new URL('./server.mjs', import.meta.url));
const SEP = String.fromCharCode(92);
const made = [];
const children = [];
const listeners = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  for (const server of listeners.splice(0)) {
    await new Promise((done) => server.close(done));
  }
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 过期地址文件：pid 不存在，令牌是开发版留下的旧值，也没有已装版的管道名。 */
function staleDataDir() {
  const root = mkdtempSync(join(tmpdir(), 'feng-pipe-fallback-'));
  made.push(root);
  mkdirSync(join(root, '运行'), { recursive: true });
  writeFileSync(
    join(root, '运行', '基座地址.json'),
    JSON.stringify({
      port: 32109,
      token: '开发版旧令牌',
      pid: 99999999,
      version: 'dev-stale',
      startedAt: new Date().toISOString(),
    }),
  );
  return root;
}

/** 和 server.mjs 的 defaultTaskMcpPipePath 同算法，给临时数据文件夹一条专用管道。 */
function pipePathFor(root) {
  return taskMcpPipeNameForDataRoot(hostname() + SEP + userInfo().username, root);
}

/** 已装版后台的替身：只认空令牌，把每条命令记下来再按 op 回包。 */
async function listenFakeBackend(path, seen) {
  const server = createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    const reply = (id, ok, result, error) => {
      socket.write(
        JSON.stringify({
          protocol: TASK_MCP_PROTOCOL,
          id,
          ok,
          ...(ok ? { result } : { error }),
        }) + '\n',
      );
    };
    socket.on('data', (chunk) => {
      buffer += String(chunk);
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim() === '') continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.protocol !== TASK_MCP_PROTOCOL) continue;
        if (message.token !== '') {
          reply(message.id, false, null, '令牌不对');
          continue;
        }
        seen.push(message);
        const payload = message.command?.payload ?? {};
        let result;
        if (payload.op === 'state') {
          result = { states: { 'task-board/state': { state: { center: { tasks: [] } } } } };
        } else if (payload.op === 'center') {
          result = {
            states: {
              'task-board/state': {
                state: {
                  center: {
                    tasks: [],
                    lastResult: {
                      requestId: payload.requestId,
                      action: payload.action,
                      ok: true,
                      error: '',
                    },
                  },
                },
              },
            },
          };
        } else if (payload.op === 'dispatch') {
          result = {
            states: {
              'dispatch/state': {
                state: {
                  dispatchRecords: [{ taskId: payload.taskId, memberIds: payload.memberIds ?? [] }],
                  dispatchFailures: [],
                  deferredTaskIds: [],
                },
              },
            },
          };
        } else {
          result = {};
        }
        reply(message.id, true, result);
      }
    });
  });
  listeners.push(server);
  await new Promise((ready, fail) => {
    server.once('error', fail);
    server.listen(path, ready);
  });
}

/** 真起一个 server.mjs 子进程，走它自己的 stdio 入口，不 mock 契约。 */
function startMcp(root) {
  const child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      FENG_DATA_DIR: root,
      FENG_MCP_PIPE: '',
      FENG_BASE_PORT: '',
      FENG_BASE_TOKEN: '',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  children.push(child);
  let stdout = '';
  let stderr = '';
  let seq = 0;
  const pending = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += String(chunk);
    const lines = stdout.split('\n');
    stdout = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() === '') continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const waiter = pending.get(message.id);
      if (waiter === undefined) continue;
      pending.delete(message.id);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  return {
    async request(method, params) {
      const id = ++seq;
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('MCP 没回复：' + stderr));
        }, 8000);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    },
    notify(method, params) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    },
    stderr: () => stderr,
  };
}

async function ready(root) {
  const client = startMcp(root);
  const init = await client.request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'pipe-fallback-test' },
  });
  expect(init.result).toBeTruthy();
  client.notify('notifications/initialized', {});
  return client;
}

async function callTool(client, name, args) {
  const reply = await client.request('tools/call', { name, arguments: args });
  if (reply.error !== undefined) throw new Error(JSON.stringify(reply.error));
  return {
    isError: reply.result?.isError,
    value: JSON.parse(reply.result?.content?.[0]?.text ?? '{}'),
  };
}

describe('基座地址过期时仍连已装版管道', () => {
  it('任务中心命令经空令牌管道送达，不碰直写桥', async () => {
    const root = staleDataDir();
    const seen = [];
    await listenFakeBackend(pipePathFor(root), seen);
    const client = await ready(root);

    const { isError, value } = await callTool(client, 'task_publish', {
      title: '过期地址也发出去',
    });

    expect(isError).toBe(false);
    expect(value).toMatchObject({ ok: true });
    expect(seen.map((message) => message.command?.payload?.op)).toEqual(['state', 'center']);
    expect(seen[0].command).toMatchObject({
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: { op: 'state' },
    });
    expect(seen[1].command).toMatchObject({
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: { op: 'center', action: 'publish' },
    });
    expect(seen.every((message) => message.token === '')).toBe(true);
    expect(existsSync(join(root, TASK_CENTER_JOURNAL_FILE))).toBe(false);
  });

  it('dispatch_task 经同一条管道送达，不再报后台没在跑', async () => {
    const root = staleDataDir();
    const seen = [];
    await listenFakeBackend(pipePathFor(root), seen);
    const client = await ready(root);

    const { isError, value } = await callTool(client, 'dispatch_task', {
      taskId: 't-fallback-1',
      title: '派出去',
      text: '走管道',
      memberId: 'm1',
    });

    expect(isError).toBe(false);
    expect(value).toMatchObject({ taskId: 't-fallback-1', status: 'dispatched' });
    expect(seen.map((message) => message.command?.payload?.op)).toEqual(['state', 'dispatch']);
    expect(seen[1].command).toMatchObject({
      pluginId: 'dispatch',
      event: 'dispatch/command',
      payload: { op: 'dispatch', taskId: 't-fallback-1', memberIds: ['m1'] },
    });
    expect(seen.every((message) => message.token === '')).toBe(true);
    expect(existsSync(join(root, TASK_CENTER_JOURNAL_FILE))).toBe(false);
  });
});
