import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTaskCenterStore, openStore } from '../../packages/store/src/index';
import { createDirectBridge } from '../../plugins/dispatch/mcp/direct.mjs';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const made: string[] = [];
const savedMcpPipe = process.env['FENG_MCP_PIPE'];
// 测试 premise 是「风没开」；本机可能正开着已装版后台在默认管道上听，
// 给它一条没人听的管道，守卫探不到后台，才是在验直写本身。
beforeEach(() => {
  process.env['FENG_MCP_PIPE'] =
    '\\\\.\\pipe\\feng-direct-test-no-backend-' + process.pid + '-' + Date.now();
});
afterEach(() => {
  if (savedMcpPipe === undefined) delete process.env['FENG_MCP_PIPE'];
  else process.env['FENG_MCP_PIPE'] = savedMcpPipe;
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Center = Record<string, unknown>;
interface CenterReply {
  states: {
    'task-board/state': { state: { center: Center } };
  };
}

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

/** 把某一件的租约改成指定时刻：模拟风关着的时候没人续租（或刚续过）。 */
function setLease(root: string, taskId: string, leaseUntil: number): void {
  const store = openStore(join(root, '设置', 'settings.db'), migrationsDir);
  try {
    const tc = createTaskCenterStore(store);
    const loaded = tc.load();
    const task = (loaded.tasks as Center[]).find((item) => item['id'] === taskId);
    if (task === undefined) throw new Error(`库里没有任务 ${taskId}`);
    (task['claim'] as Center)['leaseUntil'] = leaseUntil;
    tc.save([task as unknown as { id: string; updatedAt: number }], loaded.meta);
  } finally {
    store.close();
  }
}

/** 直接往台账里塞一条老记录：模拟很久以前应用过的请求。 */
function seedApplied(root: string, requestId: string, appliedAt: number): void {
  const store = openStore(join(root, '设置', 'settings.db'), migrationsDir);
  try {
    store.db
      .prepare('INSERT OR REPLACE INTO task_center_applied (request_id, applied_at) VALUES (?, ?)')
      .run(requestId, appliedAt);
  } finally {
    store.close();
  }
}

/** 库里记下的事件种类：重放只记一次的用例照它数。 */
function eventKinds(root: string): string[] {
  const store = openStore(join(root, '设置', 'settings.db'), migrationsDir);
  try {
    return createTaskCenterStore(store)
      .recentEvents(200)
      .map((event) => event.kind);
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
/** 主会话自己接下一件：库里就有一件租约有主的在做任务。 */
function startSelfCommand(requestId: string, taskId: string) {
  return {
    pluginId: 'task-board',
    event: 'task-board/command',
    payload: {
      op: 'center',
      action: 'startBySelf',
      requestId,
      actor: scheduler,
      input: { taskId, who: '关着的时候自己' },
    },
  };
}
/** 直写任意一条命令都能带出这次扫租约；查询也算一条。 */
const stateCommand = {
  pluginId: 'task-board',
  event: 'task-board/command',
  payload: { op: 'state', requestId: '' },
};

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
        input: { taskId, note: '提交 abc1234 做完的' },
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

  it('风关着开库顺带扫过期租约：到点没续租只写看门狗预警、不擅自标失联，和这次命令一起存下来', async () => {
    const root = tempDataDir();
    realSettingsDir(root);
    const bridge = createDirectBridge({ dataDir: root });
    const published = await send(bridge, publishCommand('r-sweep-publish'));
    const taskId = (published.states['task-board/state'].state.center['tasks'] as Center[]).find(
      (task) => task['title'] === '新活',
    )?.['id'] as string;
    expect(taskId).toBeTruthy();
    const started = await send(bridge, startSelfCommand('r-sweep-start', taskId));
    expect(started.states['task-board/state'].state.center['lastResult']).toMatchObject({
      ok: true,
    });
    expect(readTasks(root).find((task) => task['id'] === taskId)?.['status']).toBe('claimed');
    // 租约在一分钟前就到期了：风关着的这段时间没人给它续，也没人扫。
    setLease(root, taskId, Date.now() - 60_000);
    const reply = await send(bridge, stateCommand);
    const alerted = readTasks(root).find((task) => task['id'] === taskId);
    expect(alerted?.['status']).toBe('claimed');
    const claim = alerted?.['claim'] as Center | undefined;
    expect(claim?.['memberId']).toBe('关着的时候自己');
    expect(claim?.['watchAlert']).toMatchObject({ kind: 'lease_expired' });
    // 回包里的这件保持进行中并带上预警，扫出来的 watch_alert 事件一起存进了存档。
    const center = reply.states['task-board/state'].state.center;
    expect((center['tasks'] as Center[]).find((task) => task['id'] === taskId)?.['status']).toBe(
      'claimed',
    );
    expect(center['events']).toContainEqual(
      expect.objectContaining({ taskId, kind: 'watch_alert' }),
    );
  });

  it('租约还没到期的照常在做：扫一遍不动它', async () => {
    const root = tempDataDir();
    realSettingsDir(root);
    const bridge = createDirectBridge({ dataDir: root });
    const published = await send(bridge, publishCommand('r-keep-publish'));
    const taskId = (published.states['task-board/state'].state.center['tasks'] as Center[]).find(
      (task) => task['title'] === '新活',
    )?.['id'] as string;
    await send(bridge, startSelfCommand('r-keep-start', taskId));
    const leaseUntil = Date.now() + 60_000;
    setLease(root, taskId, leaseUntil);
    await send(bridge, stateCommand);
    const kept = readTasks(root).find((task) => task['id'] === taskId);
    expect(kept?.['status']).toBe('claimed');
    expect(kept?.['claim']).toMatchObject({ memberId: '关着的时候自己', leaseUntil });
  });

  it('两条命令并发发下去各拿各的回执：多槽里各占一格，不互相覆盖', async () => {
    const root = tempDataDir();
    realSettingsDir(root);
    const bridge = createDirectBridge({ dataDir: root });
    const [first, second] = await Promise.all([
      send(bridge, publishCommand('r-concurrent-a')),
      send(bridge, publishCommand('r-concurrent-b')),
    ]);
    // 两条都拿到自己那条：谁也没被另一条顶成「没等到回执」。
    expect(first.states['task-board/state'].state.center['lastResult']).toMatchObject({
      requestId: 'r-concurrent-a',
      ok: true,
    });
    expect(second.states['task-board/state'].state.center['lastResult']).toMatchObject({
      requestId: 'r-concurrent-b',
      ok: true,
    });
    // 再取一次快照：多槽 results 里两条回执各占一格，后到的没把先到的盖掉。
    const snapshot = await send(bridge, stateCommand);
    const slots = snapshot.states['task-board/state'].state.center['results'] as Center;
    expect(slots['r-concurrent-a']).toMatchObject({ requestId: 'r-concurrent-a', ok: true });
    expect(slots['r-concurrent-b']).toMatchObject({ requestId: 'r-concurrent-b', ok: true });
    // 库里两件都在、两条请求都记了台账。
    expect(readTasks(root)).toHaveLength(2);
    expect(isApplied(root, 'r-concurrent-a')).toBe(true);
    expect(isApplied(root, 'r-concurrent-b')).toBe(true);
  });

  it('同一请求编号重放只记一次：任务和事件都不多出一份', async () => {
    const root = tempDataDir();
    realSettingsDir(root);
    const bridge = createDirectBridge({ dataDir: root });
    await send(bridge, publishCommand('r-replay-once'));
    const tasksAfterFirst = readTasks(root).length;
    const eventsAfterFirst = eventKinds(root).length;
    expect(tasksAfterFirst).toBe(1);
    // 回包丢了、调用方原样重发：台账认这笔，不再跑一遍动作。
    await send(bridge, publishCommand('r-replay-once'));
    await send(bridge, publishCommand('r-replay-once'));
    expect(readTasks(root)).toHaveLength(tasksAfterFirst);
    expect(eventKinds(root)).toHaveLength(eventsAfterFirst);
  });

  it('台账清理：没有待写文件才清老记录，待写文件还在就一条不动', async () => {
    const root = tempDataDir();
    const settings = realSettingsDir(root);
    const bridge = createDirectBridge({ dataDir: root });
    const ninetyDaysAgo = Date.now() - 90 * 24 * 60 * 60 * 1000;
    seedApplied(root, 'r-old-applied', ninetyDaysAgo);
    // 待写文件还在：这几条离线改动没补写完，清台账会把它们的编号当成没做过。
    writeFileSync(join(settings, '任务中心待写.jsonl'), '{"at":1,"command":{}}\n');
    await send(bridge, publishCommand('r-prune-guarded'));
    expect(isApplied(root, 'r-old-applied')).toBe(true);
    // 待写文件补写完删掉了：老记录这时才清，最近应用的一条都不动。
    rmSync(join(settings, '任务中心待写.jsonl'), { force: true });
    await send(bridge, publishCommand('r-prune-run'));
    expect(isApplied(root, 'r-old-applied')).toBe(false);
    expect(isApplied(root, 'r-prune-run')).toBe(true);
    expect(isApplied(root, 'r-prune-guarded')).toBe(true);
  });
});

/** 把某一件直接改成「submitted + 待核」：模拟交回后异步核真还没跑、风就关了。 */
function seedPendingTask(root: string, taskId: string): void {
  const store = openStore(join(root, '设置', 'settings.db'), migrationsDir);
  try {
    const tc = createTaskCenterStore(store);
    const loaded = tc.load();
    const task = (loaded.tasks as Center[]).find((item) => item['id'] === taskId);
    if (task === undefined) throw new Error(`库里没有任务 ${taskId}`);
    task['status'] = 'submitted';
    task['commitCheck'] = { pending: true, hashes: [] };
    tc.save([task as unknown as { id: string; updatedAt: number }], loaded.meta);
  } finally {
    store.close();
  }
}

function idOfTitle(reply: CenterReply, title: string): string {
  const tasks = reply.states['task-board/state'].state.center['tasks'] as Center[];
  const id = tasks.find((task) => task['title'] === title)?.['id'];
  return typeof id === 'string' ? id : '';
}

describe('心跳回执带回上级指令', () => {
  it('下了停命令指令后，下一拍心跳的回执顶层带 watchCommand', async () => {
    const root = tempDataDir();
    realSettingsDir(root);
    const bridge = createDirectBridge({ dataDir: root });
    const reply = await send(bridge, publishCommand('r-wc-publish'));
    const taskId = (reply.states['task-board/state'].state.center['tasks'] as Center[]).find(
      (task) => task['title'] === '新活',
    )?.['id'] as string;
    await send(bridge, startSelfCommand('r-wc-start', taskId));
    const center = (requestId: string, action: string, input: Record<string, unknown>) => ({
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: { op: 'center', action, requestId, actor: scheduler, input: { taskId, ...input } },
    });
    const quiet = await send(bridge, center('r-wc-beat-0', 'heartbeat', {}));
    expect(quiet.states['task-board/state'].state.center['lastResult']).not.toHaveProperty(
      'watchCommand',
    );
    const decided = await send(
      bridge,
      center('r-wc-decide', 'watchDecision', { decision: 'stop_command', guidance: '换个做法' }),
    );
    expect(decided.states['task-board/state'].state.center['lastResult']).toMatchObject({
      ok: true,
    });
    const beat = await send(bridge, center('r-wc-beat-1', 'heartbeat', {}));
    expect(beat.states['task-board/state'].state.center['lastResult']).toMatchObject({
      requestId: 'r-wc-beat-1',
      ok: true,
      watchCommand: { seq: 1, action: 'stop_command', guidance: '换个做法' },
    });
  });
});

describe('直写桥关库后：残留异步核真不碰已关的库', () => {
  it('库里有 submitted 且待核的任务时，直写 state/publish 后不会冒出未处理异常、任务还是待核', async () => {
    const root = tempDataDir();
    realSettingsDir(root);
    const bridge = createDirectBridge({ dataDir: root });
    const seeded = await send(bridge, publishCommand('r-pending-seed'));
    const taskId = idOfTitle(seeded, '新活');
    expect(taskId).toBeTruthy();
    // 交回挂着待核、异步核真还没跑：正好撞上「风关着直写→开库→关库」这条路。
    seedPendingTask(root, taskId);

    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onRejection);
    try {
      await send(bridge, stateCommand);
      await send(bridge, publishCommand('r-pending-after'));
      // 核真若在关库后接着跑，写库会抛 database is not open：留时间让这条未处理异常冒出来。
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      process.off('unhandledRejection', onRejection);
    }

    expect(rejections).toEqual([]);
    // 待核那件原样留着，没被关库后的残留写入动到。
    const kept = readTasks(root).find((task) => task['id'] === taskId);
    expect(kept?.['status']).toBe('submitted');
    expect(kept?.['commitCheck']).toEqual({ pending: true, hashes: [] });
  });
});

describe('直写桥的 save 带行版本：别处先改过就不拿旧内容盖', () => {
  it('行版本对不上时 save 回冲突、库里还是别处那份，不静默覆盖', async () => {
    const root = tempDataDir();
    realSettingsDir(root);
    const bridge = createDirectBridge({ dataDir: root });
    const reply = await send(bridge, publishCommand('r-cas-seed'));
    const taskId = idOfTitle(reply, '新活');
    expect(taskId).toBeTruthy();

    const store = openStore(join(root, '设置', 'settings.db'), migrationsDir);
    try {
      // 按直写桥拿到任务时的样子取行版本（load 里每行的 rev，save 用它做条件写）。
      const loaded = createTaskCenterStore(store).load();
      const staleRev = (loaded.taskRevs as Record<string, number>)[taskId];
      expect(staleRev).toBeDefined();
      const task = (loaded.tasks as Center[]).find((item) => item['id'] === taskId);
      if (task === undefined) throw new Error('库里没有这件');
      // 只带任务的行版本做条件写：行版本对不上就回冲突。
      const expected = { tasks: { [taskId]: staleRev! } };

      // 别处先改过这件：标题改了、行版本跟着往前走。用当前版本写才写得进。
      const changed = { ...task, title: '别处改过的标题' };
      expect(
        createTaskCenterStore(store).save(
          [changed as unknown as { id: string; updatedAt: number }],
          loaded.meta,
          [],
          undefined,
          expected,
        ),
      ).toMatchObject({ ok: true });

      // 拿旧内容、旧版本再写一次：直写桥做了行版本条件写，回冲突而不是把别处的改动盖掉。
      const stale = createTaskCenterStore(store).save(
        [{ ...task, title: '旧内容硬写' } as unknown as { id: string; updatedAt: number }],
        loaded.meta,
        [],
        undefined,
        expected,
      );
      expect(stale.ok).toBe(false);
      expect((stale as { conflicts?: string[] }).conflicts).toContain(taskId);
      // 库里还是别处改过的那份。
      const after = createTaskCenterStore(store).load().tasks as Center[];
      expect(after.find((item) => item['id'] === taskId)?.['title']).toBe('别处改过的标题');
    } finally {
      store.close();
    }
  });
});
