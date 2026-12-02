import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createTaskCenterStore, openStore } from '../../packages/store/src/index';
import { createDirectBridge } from '../../plugins/dispatch/mcp/direct.mjs';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Center = Record<string, unknown>;
type CenterReply = {
  states: {
    'task-board/state': { state: { center: Center } };
  };
};

/** 造一个临时数据文件夹。 */
function tempDataDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'feng-direct-'));
  made.push(root);
  return root;
}

/** 和基座一样用 openStore 建一份真设置库：任务中心各表 + 已应用台账都在。 */
function realSettingsDir(root: string): string {
  const settings = join(root, '设置');
  mkdirSync(settings, { recursive: true });
  const store = openStore(join(settings, 'settings.db'), migrationsDir);
  store.close();
  return settings;
}

/** 重开库读任务清单：和直写桥用同一份存档。 */
function readTasks(root: string): Center[] {
  const store = openStore(join(root, '设置', 'settings.db'), migrationsDir);
  try {
    return createTaskCenterStore(store).load().tasks as Center[];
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

function publishCommand(requestId: string) {
  return {
    pluginId: 'task-board',
    event: 'task-board/command',
    payload: {
      op: 'center',
      action: 'publish',
      requestId,
      actor: scheduler,
      input: {
        title: '新活',
        goal: '把甲做完',
        steps: ['第一步', '第二步'],
        verify: '跑测试全过',
        writeScope: ['src/a.ts'],
        taskType: '开发',
        notes: '',
      },
    },
  };
}

async function send(bridge: ReturnType<typeof createDirectBridge>, command: unknown) {
  return (await bridge.sendCommand(command)) as CenterReply;
}

describe('风没开时的任务中心直写', () => {
  it('发布一件直写进库：库里能读到、台账记下请求、回包像在线', async () => {
    const root = tempDataDir();
    realSettingsDir(root);
    const bridge = createDirectBridge({ dataDir: root });
    const reply = await send(bridge, publishCommand('r-publish-1'));
    const center = reply.states['task-board/state'].state.center;
    // 回包形状和在线一样：请求编号 + ok，不带「已记下」的离线标记。
    expect(center['lastResult']).toMatchObject({
      requestId: 'r-publish-1',
      action: 'publish',
      ok: true,
      error: '',
    });
    expect(center['offline']).toBeUndefined();
    expect((center['tasks'] as Center[]).map((task) => task['title'])).toContain('新活');
    // 重开库：任务在、台账也记了这一笔。
    const persisted = readTasks(root);
    const published = persisted.find((task) => task['title'] === '新活');
    expect(published).toBeDefined();
    expect(published?.['status']).toBe('open');
    expect(isApplied(root, 'r-publish-1')).toBe(true);
  });

  it('验收通过后库里状态跟着变', async () => {
    const root = tempDataDir();
    realSettingsDir(root);
    const bridge = createDirectBridge({ dataDir: root });
    const reply = await send(bridge, publishCommand('r-publish-2'));
    const taskId = (reply.states['task-board/state'].state.center['tasks'] as Center[]).find(
      (task) => task['title'] === '新活',
    )?.['id'] as string;
    expect(taskId).toBeTruthy();
    const accept = await send(bridge, {
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: {
        op: 'center',
        action: 'accept',
        requestId: 'r-accept-1',
        actor: scheduler,
        input: { taskId, note: '在提交 abc 做完的' },
      },
    });
    expect(accept.states['task-board/state'].state.center['lastResult']).toMatchObject({
      requestId: 'r-accept-1',
      action: 'accept',
      ok: true,
      error: '',
    });
    const done = readTasks(root).find((task) => task['id'] === taskId);
    expect(done?.['status']).toBe('accepted');
    expect(done?.['review']).toMatchObject({ verdict: 'accepted' });
    expect(isApplied(root, 'r-accept-1')).toBe(true);
  });

  it('库里没有 settings.db 时抛错，不建空库', async () => {
    const root = tempDataDir();
    // 只有数据文件夹，没有设置库。
    mkdirSync(join(root, '设置'), { recursive: true });
    const bridge = createDirectBridge({ dataDir: root });
    await expect(send(bridge, publishCommand('r-no-db'))).rejects.toThrow('任务中心存档不存在');
    expect(existsSync(join(root, '设置', 'settings.db'))).toBe(false);
  });

  it('同一请求编号重放不再跑一遍：网断了重试不会记两遍', async () => {
    const root = tempDataDir();
    realSettingsDir(root);
    const bridge = createDirectBridge({ dataDir: root });
    await send(bridge, publishCommand('r-again'));
    expect(readTasks(root)).toHaveLength(1);
    // 同一条命令再来一次（回包丢了，调用方原样重发）：台账认账，直接回成功、不重复写。
    const again = await send(bridge, publishCommand('r-again'));
    expect(again.states['task-board/state'].state.center['lastResult']).toMatchObject({
      requestId: 'r-again',
      ok: true,
    });
    expect(readTasks(root)).toHaveLength(1);
    expect(isApplied(root, 'r-again')).toBe(true);
  });
});
