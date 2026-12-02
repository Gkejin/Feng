/* global process, URL */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createTaskCenterStore, openStore } from '@feng/store';
import { createDirectBridge } from './direct.mjs';

// 迁移目录照 packages/store 仓库里那份走：直写桥开库用的也是同一套迁移。
const MIGRATIONS_DIR = fileURLToPath(
  new URL('../../../packages/store/migrations', import.meta.url),
);

const made = [];
const listening = [];
afterEach(async () => {
  delete process.env['FENG_MCP_PIPE'];
  for (const server of listening.splice(0)) {
    await new Promise((done) => server.close(done));
  }
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 临时数据文件夹，设置/settings.db 先按迁移建好：直写桥只认已经存在的库。 */
function freshDataDir() {
  const root = mkdtempSync(join(tmpdir(), 'feng-direct-guard-'));
  made.push(root);
  mkdirSync(join(root, '设置'), { recursive: true });
  const dbFile = join(root, '设置', 'settings.db');
  const store = openStore(dbFile, MIGRATIONS_DIR);
  store.close();
  return { root, dbFile };
}

/** 每条用例一条自己的管道，不和用户正开着的风抢。 */
function pipePath() {
  const tail = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\feng-direct-guard-${tail}`
    : join(tmpdir(), `feng-direct-guard-${tail}.sock`);
}

/** 起一条「后台在听」的管道：连上就断，这条用例只关心连不连得上。 */
async function listenPipe(path) {
  const server = createServer((socket) => socket.destroy());
  listening.push(server);
  await new Promise((ready, fail) => {
    server.once('error', fail);
    server.listen(path, ready);
  });
  return server;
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

describe('直写桥遇后台在跑', () => {
  it('管道连得上时 publish 被拒，库一个字节都没动', async () => {
    const { root, dbFile } = freshDataDir();
    const path = pipePath();
    process.env['FENG_MCP_PIPE'] = path;
    const bridge = createDirectBridge({ dataDir: root });
    // 先在没有后台时写进去一件，后面被拒时库里得有东西可比。
    await bridge.sendCommand(publishCommand('甲', 'req-before'));
    const before = readFileSync(dbFile);

    await listenPipe(path);
    await expect(bridge.sendCommand(publishCommand('乙', 'req-guarded'))).rejects.toThrow(
      '风后台在跑，改任务中心走管道',
    );
    expect(readFileSync(dbFile).equals(before)).toBe(true);
    expect(titlesInDb(dbFile)).toEqual(['甲']);
  });

  it('管道连不上时照旧写进任务库', async () => {
    const { root, dbFile } = freshDataDir();
    // 没人听这条管道：后台没开，直写照旧。
    process.env['FENG_MCP_PIPE'] = pipePath();
    const bridge = createDirectBridge({ dataDir: root });
    const reply = await bridge.sendCommand(publishCommand('甲', 'req-direct'));
    const center = reply.states['task-board/state'].state.center;
    expect(center.lastResult).toMatchObject({
      requestId: 'req-direct',
      action: 'publish',
      ok: true,
    });
    expect(center.tasks.map((task) => task.title)).toEqual(['甲']);
    expect(titlesInDb(dbFile)).toEqual(['甲']);
  });
});
