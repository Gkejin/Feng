import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as Contracts from '@feng/contracts';
import { createTaskCenterStore, openStore } from '../../packages/store/src/index';
import { createDirectBridge } from '../../plugins/dispatch/mcp/direct.mjs';
// .mjs 没有声明文件：按地址动态 import，类型由下面本地的接口说了算。
const replayModule = (await import(
  new URL('../../plugins/dispatch/mcp/replay-journal-direct.mjs', import.meta.url).href
)) as Record<string, unknown>;

/**
 * 每条用例自己的死管道：真风后台在听按「主机+用户」算的那条
 * （地址文件 pid 已死时 clientTaskMcpPipePath 就退回它，直写桥还会按默认路径空令牌探一次 state），
 * 这里换成当前用例的随机死管道，测试不会连上真风后台。
 */
const pipes = vi.hoisted(() => ({ direct: '', dead: '' }));

vi.mock('@feng/contracts', async (importOriginal) => {
  const actual = await importOriginal<typeof Contracts>();
  return {
    ...actual,
    // 只换按数据文件夹算的那条：它退回的名字正是用户真风后台在听的那条。
    clientTaskMcpPipePath: async (
      override: string | undefined,
      identity: string,
      dataRoot?: string,
    ) => {
      if (typeof override === 'string' && override !== '') return override;
      if (typeof dataRoot === 'string' && dataRoot === pipes.direct) return pipes.dead;
      return await actual.clientTaskMcpPipePath(override, identity, dataRoot);
    },
  };
});

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const made: string[] = [];
afterEach(() => {
  delete process.env['FENG_DATA_DIR'];
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 这条用例的死管道：谁也不听，连上去就是失败。 */
function deadPipePath(): string {
  const tail = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\feng-replay-direct-dead-${tail}`
    : join(tmpdir(), `feng-replay-direct-dead-${tail}.sock`);
}

type Task = Record<string, unknown>;
interface CenterReply {
  states: { 'task-board/state': { state: { center: { tasks: Task[] } } } };
}

interface ReplayPlanItem {
  readonly action: string;
  readonly taskId: string;
  readonly title: string;
  readonly outcome: string;
}

interface ReplayResult {
  readonly done: number;
  readonly failed: number;
  readonly left: number;
  readonly plan: readonly ReplayPlanItem[];
}

/** 重放可以换掉发命令的一头、模拟 Windows 改名抖动、指定算作哪一回。 */
interface ReplayOptions {
  readonly dataDir: string;
  readonly dryRun?: boolean;
  readonly runId?: string;
  readonly bridge?: { sendCommand: (command: unknown) => Promise<unknown> };
  readonly io?: {
    readonly renameSync?: (from: string, to: string) => void;
    readonly sleep?: (ms: number) => void;
    readonly warn?: (message: string) => void;
  };
}

// .mjs 没有声明文件：在测试里给它一份本地类型，别让整份测试掉进 any。
const replayJournalDirect = (
  replayModule as unknown as {
    replayJournalDirect: (options: ReplayOptions) => Promise<ReplayResult>;
  }
).replayJournalDirect;

function tempDataDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'feng-replay-direct-'));
  made.push(root);
  // 直写桥按数据文件夹算管道，探默认路径时读的是 FENG_DATA_DIR：两处都指向这条用例的死管道。
  pipes.direct = root;
  pipes.dead = deadPipePath();
  process.env['FENG_DATA_DIR'] = root;
  return root;
}

/** 真设置库：任务中心各表和已应用台账都在。 */
function realSettingsDir(root: string): string {
  const settings = join(root, '设置');
  mkdirSync(settings, { recursive: true });
  const store = openStore(join(settings, 'settings.db'), migrationsDir);
  store.close();
  return settings;
}

function readTasks(root: string): Task[] {
  const store = openStore(join(root, '设置', 'settings.db'), migrationsDir);
  try {
    return createTaskCenterStore(store).load().tasks as Task[];
  } finally {
    store.close();
  }
}

function isApplied(root: string, requestId: string): boolean {
  const store = openStore(join(root, '设置', 'settings.db'), migrationsDir);
  try {
    return createTaskCenterStore(store).isApplied(requestId);
  } finally {
    store.close();
  }
}

const scheduler = { role: 'scheduler', memberId: 'main-brain' };

function publishCommand(requestId: string, title = '新活') {
  return {
    pluginId: 'task-board',
    event: 'task-board/command',
    payload: {
      op: 'center',
      action: 'publish',
      requestId,
      actor: scheduler,
      input: {
        title,
        goal: '把甲做完',
        steps: ['第一步'],
        verify: '跑测试全过',
        writeScope: ['src/a.ts'],
        taskType: '开发',
        notes: '',
      },
    },
  };
}

function acceptCommand(requestId: string, taskId: string) {
  return {
    pluginId: 'task-board',
    event: 'task-board/command',
    payload: {
      op: 'center',
      action: 'accept',
      requestId,
      actor: scheduler,
      input: { taskId, note: '提交 abc1234 里打勾' },
    },
  };
}

function pendingLine(at: number, command: unknown): string {
  return JSON.stringify({ at, command });
}

function writePending(root: string, lines: string[]): string {
  const file = join(root, '设置', '任务中心待写.jsonl');
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
  return file;
}

describe('风启动前直写待写清单', () => {
  it('按顺序发布、打勾，补不进的挪走，坏行丢掉，待写清空且重跑幂等', async () => {
    const root = tempDataDir();
    const settings = realSettingsDir(root);
    const bridge = createDirectBridge({ dataDir: root });
    const seeded = (await bridge.sendCommand(publishCommand('seed-1', '旧活'))) as CenterReply;
    const seededId = seeded.states['task-board/state'].state.center.tasks.find(
      (task) => task['title'] === '旧活',
    )?.['id'] as string;
    expect(seededId).toBeTruthy();

    const pending = writePending(root, [
      pendingLine(1, publishCommand('r-publish', '待写新活')),
      pendingLine(2, acceptCommand('r-accept', seededId)),
      pendingLine(3, acceptCommand('r-missing', '不存在的任务')),
      '{不是 JSON',
    ]);
    const result = await replayJournalDirect({ dataDir: root });
    expect(result).toMatchObject({ done: 3, failed: 1, left: 0 });
    expect(existsSync(pending)).toBe(false);

    const tasks = readTasks(root);
    expect(tasks.find((task) => task['title'] === '旧活')?.['status']).toBe('accepted');
    expect(tasks.find((task) => task['title'] === '待写新活')?.['status']).toBe('open');
    expect(isApplied(root, 'r-publish')).toBe(true);
    expect(isApplied(root, 'r-accept')).toBe(true);
    expect(isApplied(root, 'r-missing')).toBe(false);

    const stuckFile = join(settings, '任务中心补不进.jsonl');
    const stuck = readFileSync(stuckFile, 'utf8');
    expect(stuck).toContain('"r-missing"');
    expect(stuck).not.toContain('"r-accept"');
    expect(stuck).not.toContain('{不是 JSON');

    expect(await replayJournalDirect({ dataDir: root })).toMatchObject({
      done: 0,
      failed: 0,
      left: 0,
      plan: [],
    });
    expect(readFileSync(stuckFile, 'utf8')).toBe(stuck);
  });

  it('dryRun 只算计划，不写待写文件、不写补不进、不动任务库', async () => {
    const root = tempDataDir();
    const settings = realSettingsDir(root);
    const bridge = createDirectBridge({ dataDir: root });
    const seeded = (await bridge.sendCommand(publishCommand('seed-dry', '旧活'))) as CenterReply;
    const seededId = seeded.states['task-board/state'].state.center.tasks.find(
      (task) => task['title'] === '旧活',
    )?.['id'] as string;
    const pending = writePending(root, [
      pendingLine(1, publishCommand('r-dry', '不该落库')),
      pendingLine(2, acceptCommand('r-dry-accept', seededId)),
      '{坏行',
    ]);
    const before = readFileSync(pending, 'utf8');
    const titlesBefore = readTasks(root).map((task) => task['title']);

    const result = await replayJournalDirect({ dataDir: root, dryRun: true });
    expect(result).toMatchObject({ done: 0, failed: 0, left: 0 });
    expect(result.plan).toMatchObject([
      { action: 'publish', title: '不该落库' },
      { action: 'accept', taskId: seededId },
      { action: '' },
    ]);
    expect(readFileSync(pending, 'utf8')).toBe(before);
    expect(existsSync(join(settings, '任务中心补不进.jsonl'))).toBe(false);
    expect(readTasks(root).map((task) => task['title'])).toEqual(titlesBefore);
  });

  it('库打不开时抛错的那行和后面的都留着，不挪进补不进', async () => {
    const root = tempDataDir();
    mkdirSync(join(root, '设置'), { recursive: true });
    const pending = writePending(root, [
      pendingLine(1, publishCommand('r-kept-1', '甲')),
      pendingLine(2, publishCommand('r-kept-2', '乙')),
    ]);
    const before = readFileSync(pending, 'utf8');

    const result = await replayJournalDirect({ dataDir: root });
    expect(result).toMatchObject({ done: 0, failed: 0, left: 2 });
    expect(result.plan.map((item) => item.outcome)).toEqual(['kept-error', 'kept-stopped']);
    expect(readFileSync(pending, 'utf8')).toBe(before);
    expect(existsSync(join(root, '设置', '任务中心补不进.jsonl'))).toBe(false);
  });
});

/** 真插件补成一条时的回包形状。 */
function okReply(requestId: string) {
  return {
    states: { 'task-board/state': { state: { center: { lastResult: { requestId, ok: true } } } } },
  };
}

describe('毒丸与 Windows 抖动', () => {
  it('连续 3 次都补不进的那条挪进补不进文件，后面的照常落地', async () => {
    const root = tempDataDir();
    const settings = realSettingsDir(root);
    const pending = writePending(root, [
      pendingLine(1, publishCommand('r-poison', '毒丸')),
      pendingLine(2, publishCommand('r-after', '后面的活')),
    ]);
    const bridge = {
      sendCommand: (command: unknown) => {
        const requestId = (command as { payload: { requestId: string } }).payload.requestId;
        if (requestId === 'r-poison') return Promise.reject(new Error('库忙'));
        return Promise.resolve(okReply(requestId));
      },
    };
    expect(await replayJournalDirect({ dataDir: root, bridge, runId: 'run-1' })).toMatchObject({
      done: 0,
      failed: 0,
      left: 2,
    });
    expect(await replayJournalDirect({ dataDir: root, bridge, runId: 'run-2' })).toMatchObject({
      done: 0,
      failed: 0,
      left: 2,
    });
    expect(await replayJournalDirect({ dataDir: root, bridge, runId: 'run-3' })).toMatchObject({
      done: 1,
      failed: 1,
      left: 0,
    });
    expect(existsSync(pending)).toBe(false);
    const stuck = readFileSync(join(settings, '任务中心补不进.jsonl'), 'utf8');
    expect(stuck).toContain('r-poison');
    expect(stuck).not.toContain('r-after');
  });

  it('补写途中追加的新行接在后面留着，一行不丢', async () => {
    const root = tempDataDir();
    realSettingsDir(root);
    const pending = writePending(root, [pendingLine(1, publishCommand('r-first', '先的活'))]);
    const bridge = {
      sendCommand: (command: unknown) => {
        const requestId = (command as { payload: { requestId: string } }).payload.requestId;
        // 补写正跑到一半，另一个进程（风没开时的 MCP）又追加了一条
        appendFileSync(
          pending,
          pendingLine(2, publishCommand('r-late', '后来的活')) + '\n',
          'utf8',
        );
        return Promise.resolve(okReply(requestId));
      },
    };
    const result = await replayJournalDirect({ dataDir: root, bridge, runId: 'run-1' });
    expect(result).toMatchObject({ done: 1, left: 1 });
    const leftLines = readFileSync(pending, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '');
    expect(leftLines).toHaveLength(1);
    expect(leftLines[0]).toContain('r-late');
  });

  it('改名被占（EBUSY）抖两下：等一会儿重试成功后不留临时文件', async () => {
    const root = tempDataDir();
    realSettingsDir(root);
    const pending = writePending(root, [pendingLine(1, publishCommand('r-hold', '留下的活'))]);
    const bridge = { sendCommand: () => Promise.reject(new Error('库忙')) };
    let failures = 2;
    const slept: number[] = [];
    const result = await replayJournalDirect({
      dataDir: root,
      bridge,
      runId: 'run-1',
      io: {
        sleep: (ms: number) => {
          slept.push(ms);
        },
        renameSync: (from: string, to: string) => {
          if (failures > 0) {
            failures -= 1;
            throw Object.assign(new Error('EBUSY: resource busy or locked, rename'), {
              code: 'EBUSY',
            });
          }
          renameSync(from, to);
        },
      },
    });
    expect(result).toMatchObject({ done: 0, failed: 0, left: 1 });
    expect(slept).toHaveLength(2);
    expect(readdirSync(join(root, '设置')).filter((name) => name.includes('.tmp'))).toEqual([]);
    expect(readFileSync(pending, 'utf8')).toContain('r-hold');
  });
});
