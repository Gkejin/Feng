/* global process, URL */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TASK_MCP_PROTOCOL, taskMcpPipeNameForDataRoot } from '@feng/contracts';
import { createTaskCenterStore, openStore } from '@feng/store';
import { createDirectBridge } from './direct.mjs';

const MIGRATIONS_DIR = fileURLToPath(
  new URL('../../../packages/store/migrations', import.meta.url),
);
const SEP = String.fromCharCode(92);
const IDENTITY = hostname() + SEP + userInfo().username;
const made = [];
const listeners = [];

/**
 * 每条用例自己的死管道：真风后台在听按「主机+用户」算的那条
 * （地址文件 pid 已死时 clientTaskMcpPipePath 就退回它），这里换成当前用例的随机死管道，
 * 测试不会连上真风后台。
 */
const pipes = vi.hoisted(() => ({ direct: '', dead: '' }));

vi.mock('@feng/contracts', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    // 只换地址文件那条：它退回的名字正是用户真风后台在听的那条。
    clientTaskMcpPipePath: async (override, identity, dataRoot) => {
      if (typeof override === 'string' && override !== '') return override;
      if (typeof dataRoot === 'string' && dataRoot === pipes.direct) return pipes.dead;
      return await actual.clientTaskMcpPipePath(override, identity, dataRoot);
    },
  };
});

afterEach(async () => {
  delete process.env['FENG_MCP_PIPE'];
  delete process.env['FENG_DATA_DIR'];
  for (const server of listeners.splice(0)) {
    await new Promise((done) => server.close(done));
  }
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 死掉的开发版留下的管道名：没人听，direct.mjs 按地址文件算出来就是它。 */
function deadPipePath() {
  const tail = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\feng-direct-pipe-dead-${tail}`
    : join(tmpdir(), `feng-direct-pipe-dead-${tail}.sock`);
}

/**
 * 一份数据文件夹给直写桥（里面有过期地址文件），另一份给 MCP 进程算默认管道；
 * 这样测的是「pid 判不活但默认管道有人答」那条新路，不是旧的地址文件那条。
 */
function freshDirs() {
  const direct = mkdtempSync(join(tmpdir(), 'feng-direct-pipe-alive-'));
  const installed = mkdtempSync(join(tmpdir(), 'feng-direct-pipe-alive-'));
  made.push(direct, installed);
  mkdirSync(join(direct, '设置'), { recursive: true });
  const dbFile = join(direct, '设置', 'settings.db');
  const store = openStore(dbFile, MIGRATIONS_DIR);
  store.close();
  mkdirSync(join(direct, '运行'), { recursive: true });
  // 这条用例自己的死管道：地址文件 pid 已死时退回的「主机+用户」名字由它顶替（见上面的 mock）。
  pipes.direct = direct;
  pipes.dead = deadPipePath();
  writeFileSync(
    join(direct, '运行', '基座地址.json'),
    JSON.stringify({
      port: 32111,
      token: '开发版旧令牌',
      pid: 99999999,
      version: 'dev-stale',
      startedAt: new Date().toISOString(),
      pipe: pipes.dead,
    }),
  );
  process.env['FENG_DATA_DIR'] = installed;
  delete process.env['FENG_MCP_PIPE'];
  return { direct, dbFile, pipe: taskMcpPipeNameForDataRoot(IDENTITY, installed) };
}

/** 已装版后台的替身：按管道协议给每条命令回 ok，并把收到的消息记下来。 */
async function listenBackend(path, seen) {
  const server = createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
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
        if (message?.protocol !== TASK_MCP_PROTOCOL) continue;
        seen.push(message);
        socket.write(
          JSON.stringify({
            protocol: TASK_MCP_PROTOCOL,
            id: message.id,
            ok: true,
            result: { states: { 'task-board/state': { state: { center: { tasks: [] } } } } },
          }) + '\n',
        );
      }
    });
  });
  listeners.push(server);
  await new Promise((ready, fail) => {
    server.once('error', fail);
    server.listen(path, ready);
  });
}

function publishCommand(title, requestId) {
  return {
    pluginId: 'task-board',
    event: 'task-board/command',
    payload: {
      op: 'center',
      action: 'publish',
      requestId,
      input: { title, goal: '写进任务库', steps: ['一步'], verify: '看一眼', readOnly: true },
    },
  };
}

function titlesInDb(dbFile) {
  const store = openStore(dbFile, MIGRATIONS_DIR);
  try {
    return createTaskCenterStore(store)
      .load()
      .tasks.map((task) => task.title);
  } finally {
    store.close();
  }
}

describe('直写桥：pid 死了但默认管道有人答', () => {
  it('默认管道能答 state 时 publish 被拒，库一个字节都没动', async () => {
    const { direct, dbFile, pipe } = freshDirs();
    const seen = [];
    await listenBackend(pipe, seen);
    const bridge = createDirectBridge({ dataDir: direct });
    const before = readFileSync(dbFile);
    await expect(bridge.sendCommand(publishCommand('甲', 'req-alive'))).rejects.toThrow(
      '风后台在跑，改任务中心走管道',
    );
    expect(readFileSync(dbFile).equals(before)).toBe(true);
    expect(titlesInDb(dbFile)).toEqual([]);
    expect(
      seen.some(
        (m) =>
          m.token === '' &&
          m.command?.pluginId === 'task-board' &&
          m.command?.payload?.op === 'state',
      ),
    ).toBe(true);
  });

  it('默认管道连不上时照旧写进任务库', async () => {
    const { direct, dbFile } = freshDirs();
    // 两条管道都没人听：后台没开，直写照旧。
    const bridge = createDirectBridge({ dataDir: direct });
    const reply = await bridge.sendCommand(publishCommand('甲', 'req-direct'));
    const center = reply.states['task-board/state'].state.center;
    expect(center.lastResult).toMatchObject({
      requestId: 'req-direct',
      action: 'publish',
      ok: true,
    });
    expect(titlesInDb(dbFile)).toEqual(['甲']);
  });
});
