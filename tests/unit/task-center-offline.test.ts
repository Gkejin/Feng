import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { TASK_CENTER_JOURNAL_FILE } from '@feng/contracts';
import {
  replayTaskCenterJournal,
  type JournalWriteFs,
} from '../../apps/shell/src/task-center-journal';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';
import { createOfflineBridge, readJournal } from '../../plugins/dispatch/mcp/offline.mjs';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 造一个数据文件夹：设置/settings.db 里放一件任务。 */
function dataDir(): { root: string; settings: string } {
  const root = mkdtempSync(join(tmpdir(), 'feng-offline-'));
  made.push(root);
  const settings = join(root, '设置');
  mkdirSync(settings, { recursive: true });
  const db = new DatabaseSync(join(settings, 'settings.db'));
  db.exec(
    'CREATE TABLE task_center_tasks (id TEXT PRIMARY KEY, data TEXT, updated_at INTEGER);' +
      'CREATE TABLE task_center_meta (slot INTEGER PRIMARY KEY, data TEXT);',
  );
  db.prepare('INSERT INTO task_center_tasks VALUES (?, ?, ?)').run(
    't1',
    JSON.stringify({ id: 't1', title: '已有的活', status: 'open', version: 1 }),
    1,
  );
  db.prepare('INSERT INTO task_center_meta VALUES (1, ?)').run(JSON.stringify({ paused: true }));
  db.close();
  return { root, settings };
}

async function call(
  server: ReturnType<typeof createMcpServer>,
  name: string,
  args: Record<string, unknown>,
) {
  const reply = (await server.handleMessage({
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as { result: { content: { text: string }[]; isError: boolean } };
  return {
    isError: reply.result.isError,
    value: JSON.parse(reply.result.content[0]!.text) as Record<string, unknown>,
  };
}

async function ready(sendCommand: (command: unknown) => Promise<unknown>) {
  const server = createMcpServer({ sendCommand, role: 'scheduler' });
  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't' } },
  });
  await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return server;
}

describe('风没开时的任务中心', () => {
  it('看任务：只读库里的存档，标明离线和待补几条', async () => {
    const { root } = dataDir();
    const server = await ready(createOfflineBridge(root).sendCommand);
    const { isError, value } = await call(server, 'task_list', {});
    expect(isError).toBe(false);
    expect(value['offline']).toBe(true);
    // 自动派开关去掉了：离线快照不再带 paused。
    expect('paused' in value).toBe(false);
    expect(value['pendingCount']).toBe(0);
    expect((value['tasks'] as { id: string }[]).map((task) => task.id)).toEqual(['t1']);
  });

  it('改任务：记进待写文件，回「已记下」，再看时待补数跟着涨', async () => {
    const { root, settings } = dataDir();
    const server = await ready(createOfflineBridge(root, () => 42).sendCommand);
    const { isError, value } = await call(server, 'task_edit', {
      taskId: 't1',
      note: '做完一半',
      changes: { goal: '做完一半' },
    });
    expect(isError).toBe(false);
    expect(value).toMatchObject({ ok: true, queued: true });
    const journal = readJournal(settings);
    expect(journal).toHaveLength(1);
    expect(journal[0]).toMatchObject({ at: 42, command: { pluginId: 'task-board' } });
    expect((await call(server, 'task_list', {})).value['pendingCount']).toBe(1);
  });

  it('离线提议和审批也记进待写，风开着才能做的照旧不记', async () => {
    const { root, settings } = dataDir();
    const bridge = createOfflineBridge(root, () => 55);
    for (const action of ['propose', 'approveProposal']) {
      await bridge.sendCommand({
        pluginId: 'task-board',
        event: 'task-board/command',
        payload: {
          op: 'center',
          action,
          requestId: action,
          // propose 要写清递的什么：离线桥和在线一样先校验参数，不合法不记
          input: action === 'propose' ? { title: '递方案' } : { taskId: 't1' },
        },
      });
    }
    const journal = readJournal(settings);
    expect(journal).toHaveLength(2);
    expect(journal[0]).toMatchObject({ at: 55, command: { payload: { action: 'propose' } } });
    expect(journal[1]).toMatchObject({
      at: 55,
      command: { payload: { action: 'approveProposal' } },
    });
  });

  it('领活、交活这类要在跑的风才能做的，风没开就说清楚，不记', async () => {
    const { root, settings } = dataDir();
    const bridge = createOfflineBridge(root);
    await expect(
      bridge.sendCommand({
        pluginId: 'task-board',
        event: 'task-board/command',
        payload: { op: 'center', action: 'stuck', requestId: 'r' },
      }),
    ).rejects.toThrow('风没开');
    expect(existsSync(join(settings, TASK_CENTER_JOURNAL_FILE))).toBe(false);
  });

  it('风打开后按顺序补写：补成的去掉，没补成的连同后面的都留着下次再补', async () => {
    const { root, settings } = dataDir();
    const bridge = createOfflineBridge(root);
    for (const id of ['a', 'b', 'c']) {
      await bridge.sendCommand({
        pluginId: 'task-board',
        event: 'task-board/command',
        payload: {
          op: 'center',
          action: 'edit',
          requestId: id,
          input: { taskId: 't1', changes: { title: '改' }, note: '改' },
        },
      });
    }
    const sent: string[] = [];
    const result = await replayTaskCenterJournal(
      settings,
      (command) => {
        const payload = (command as { payload: { requestId: string } }).payload;
        sent.push(payload.requestId);
        if (payload.requestId === 'b') return Promise.reject(new Error('还没起来'));
        return Promise.resolve({
          states: {
            'task-board/state': {
              state: { center: { lastResult: { requestId: payload.requestId } } },
            },
          },
        });
      },
      'run-1',
    );
    expect(sent).toEqual(['a', 'b']);
    expect(result).toEqual({ done: 1, left: 2 });
    const again = await replayTaskCenterJournal(
      settings,
      (command) => {
        const payload = (command as { payload: { requestId: string } }).payload;
        return Promise.resolve({
          states: {
            'task-board/state': {
              state: { center: { lastResult: { requestId: payload.requestId } } },
            },
          },
        });
      },
      'run-2',
    );
    expect(again).toEqual({ done: 2, left: 0 });
    expect(existsSync(join(settings, TASK_CENTER_JOURNAL_FILE))).toBe(false);
  });

  it('没有待写文件就什么都不做', async () => {
    const { settings } = dataDir();
    expect(await replayTaskCenterJournal(settings, () => Promise.resolve(null), 'run-3')).toEqual({
      done: 0,
      left: 0,
    });
    expect(readFileSync(join(settings, 'settings.db')).length).toBeGreaterThan(0);
  });

  it('查任务发 op state 也按看任务中心处理：回离线快照，不记待写', async () => {
    const { root, settings } = dataDir();
    const bridge = createOfflineBridge(root);
    const reply = (await bridge.sendCommand({
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: { op: 'state', taskId: 't1' },
    })) as {
      states: { 'task-board/state': { state: { center: Record<string, unknown> } } };
    };
    const center = reply.states['task-board/state'].state.center;
    expect(center['offline']).toBe(true);
    expect('paused' in center).toBe(false);
    expect((center['tasks'] as { id: string }[]).map((task) => task.id)).toEqual(['t1']);
    expect(existsSync(join(settings, TASK_CENTER_JOURNAL_FILE))).toBe(false);
  });

  it('query_task 走真离线桥查到待补写任务', async () => {
    const { root, settings } = dataDir();
    const at = 42;
    const entry = {
      at,
      command: {
        pluginId: 'task-board',
        event: 'task-board/command',
        payload: {
          op: 'center',
          action: 'publish',
          requestId: 'mcp-center-1-1',
          input: { taskId: 't-pending', title: '待补写的活', note: '' },
        },
      },
    };
    writeFileSync(join(settings, TASK_CENTER_JOURNAL_FILE), `${JSON.stringify(entry)}\n`, 'utf8');
    const server = await ready(createOfflineBridge(root, () => at).sendCommand);
    const { isError, value } = await call(server, 'query_task', { taskId: 't-pending' });
    expect(isError).toBe(false);
    expect(value).toMatchObject({
      offline: true,
      note: '风没开，已记下，风打开后补写',
      taskId: 't-pending',
      pending: [{ action: 'publish', taskId: 't-pending', title: '待补写的活' }],
    });
  });
});
/** 插件回了这一条的结果：和在线补写的回包一个形状。 */
function landedReply(requestId: string) {
  return {
    states: { 'task-board/state': { state: { center: { lastResult: { requestId, ok: true } } } } },
  };
}

/** 照真实文件系统造一份写盘依赖，单测里换掉其中一步来模拟 Windows 上文件被占着。 */
function writeFs(overrides: Partial<JournalWriteFs> = {}): JournalWriteFs {
  return {
    openSync: (path, flags) => openSync(path, flags),
    writeFileSync: (fd, text, encoding) => writeFileSync(fd, text, encoding),
    fsyncSync: (fd) => fsyncSync(fd),
    closeSync: (fd) => closeSync(fd),
    renameSync: (from, to) => renameSync(from, to),
    existsSync: (path) => existsSync(path),
    unlinkSync: (path) => unlinkSync(path),
    sleep: () => Promise.resolve(),
    warn: () => undefined,
    pid: process.pid,
    ...overrides,
  };
}

/** Windows 上文件被别的程序占着时改名抛的错。 */
function busyRenameError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code + ': operation not permitted, rename'), { code });
}

/** 待写文件里还剩哪几条（按记下的顺序）。 */
function pendingIds(settings: string): string[] {
  return readJournal(settings).map((entry) => {
    const command = (entry as { command?: { payload?: { requestId?: unknown } } }).command;
    const id = command?.payload?.requestId;
    return typeof id === 'string' ? id : '';
  });
}

describe('补写途中并发追加与 Windows 抖动', () => {
  it('补写跑到一半风没开的一侧又记下一条：新行接在后面留着，一行不丢', async () => {
    const { root, settings } = dataDir();
    const bridge = createOfflineBridge(root);
    for (const id of ['a', 'b']) {
      await bridge.sendCommand({
        pluginId: 'task-board',
        event: 'task-board/command',
        payload: {
          op: 'center',
          action: 'edit',
          requestId: id,
          input: { taskId: 't1', changes: { title: '改' }, note: '改' },
        },
      });
    }
    const sent: string[] = [];
    const result = await replayTaskCenterJournal(
      settings,
      async (command) => {
        const requestId = (command as { payload: { requestId: string } }).payload.requestId;
        sent.push(requestId);
        if (requestId === 'a') {
          // 补写正跑到一半，另一个进程（风没开时的 MCP）又追加了一条
          await bridge.sendCommand({
            pluginId: 'task-board',
            event: 'task-board/command',
            payload: {
              op: 'center',
              action: 'edit',
              requestId: 'late',
              input: { taskId: 't1', changes: { title: '改' }, note: '改' },
            },
          });
        }
        return landedReply(requestId);
      },
      'run-1',
    );
    expect(sent).toEqual(['a', 'b']);
    expect(result).toEqual({ done: 2, left: 1 });
    expect(pendingIds(settings)).toEqual(['late']);
  });

  it('改名被占（EBUSY）抖两下：隔一会儿重试成功后不留临时文件', async () => {
    const { root, settings } = dataDir();
    const bridge = createOfflineBridge(root);
    await bridge.sendCommand({
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: {
        op: 'center',
        action: 'edit',
        requestId: 'a',
        input: { taskId: 't1', changes: { title: '改' }, note: '改' },
      },
    });
    let failures = 2;
    const renamed: string[] = [];
    const slept: number[] = [];
    const result = await replayTaskCenterJournal(
      settings,
      () => Promise.resolve({}),
      'run-1',
      undefined,
      writeFs({
        renameSync: (from, to) => {
          renamed.push(from);
          if (failures > 0) {
            failures -= 1;
            throw busyRenameError('EBUSY');
          }
          renameSync(from, to);
        },
        sleep: (ms) => {
          slept.push(ms);
          return Promise.resolve();
        },
      }),
    );
    expect(result).toEqual({ done: 0, left: 1 });
    expect(renamed).toHaveLength(3);
    expect(slept).toHaveLength(2);
    expect(readdirSync(settings).filter((name) => name.includes('.tmp'))).toEqual([]);
    expect(pendingIds(settings)).toEqual(['a']);
  });
});
