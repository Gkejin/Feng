import { describe, expect, it, vi } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

// 派活等回帧用的是 node:timers 的 setTimeout：等满 30 秒的单测跑不起，
// 把 1 秒以上的延时压到 5 毫秒，其余照旧，量的是「到点没回帧」这一路。
vi.mock('node:timers', () => ({
  setTimeout: (run: () => void, ms?: number, ...args: unknown[]) =>
    globalThis.setTimeout(run, ms !== undefined && ms >= 1_000 ? 5 : ms, ...args),
  clearTimeout: (id: ReturnType<typeof globalThis.setTimeout>) => globalThis.clearTimeout(id),
}));

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ACP_COMMAND_EVENT = 'acp/command';
const NOTICE_EVENT = 'dispatch/notice';
const WORKTREES_COMMAND_EVENT = 'worktrees/command';
const WORKTREES_STATE_EVENT = 'worktrees/state';
const SESSION_ENV_EVENT = 'session/env';
const DISPATCH_STATE_EVENT = 'dispatch/state';
const WORKTREE_TASK_ID = 'center-task-1';
const WORKTREE_PATH = 'D:/副本/center-task-1';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface HarnessEvent {
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

interface Harness {
  readonly events: HarnessEvent[];
  dispatch(payload: Record<string, unknown>): Promise<void>;
  command(payload: Record<string, unknown>): Promise<unknown>;
  on(event: string, handler: Listener): () => void;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
}

function makeWorktreeStore(): Record<string, unknown> {
  const rows = [
    {
      id: 'wt-1',
      taskId: WORKTREE_TASK_ID,
      worktreePath: WORKTREE_PATH,
      memberId: 'fake-member',
    },
  ];
  return {
    list: () => rows.map((row) => ({ ...row })),
    getById: (id: string) => rows.find((row) => row.id === id) ?? null,
    getByTask: (taskId: string) => rows.find((row) => row.taskId === taskId) ?? null,
  };
}

async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) {
        void handler(payload);
      }
    },
    on(event: string, handler: Listener) {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () => {
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
      };
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    'worktrees:store': makeWorktreeStore(),
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  };
  await applyDispatch(ctx, resources);
  return {
    events,
    async dispatch(payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    async command(payload) {
      let result: unknown;
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        result = await handler(payload);
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      return result;
    },
    on(event, handler) {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () => {
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
      };
    },
    async emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) {
        await handler(payload);
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
  };
}

function opsOf(events: HarnessEvent[], event: string, op: string): Record<string, unknown>[] {
  return events
    .filter((item) => item.event === event && item.payload['op'] === op)
    .map((item) => item.payload);
}

function noticesOf(events: HarnessEvent[]): Record<string, unknown>[] {
  return events.filter((item) => item.event === NOTICE_EVENT).map((item) => item.payload);
}

function checkpointLabels(events: HarnessEvent[]): unknown[] {
  return opsOf(events, WORKTREES_COMMAND_EVENT, 'checkpoint').map((item) => item['label']);
}

function dispatchPayload(taskId: string, withWorktree: boolean): Record<string, unknown> {
  return {
    taskId,
    sessionId: `m9-${taskId}`,
    memberId: 'fake-member',
    title: `任务 ${taskId}`,
    text: '检查工作副本',
    ...(withWorktree ? { worktree: 'wt-1' } : {}),
  };
}

describe('dispatch/server 发话前给工作副本打检查点', () => {
  it('发话前打一条检查点，标签记「第 1 轮开始前」，命令排在 prompt 前面', async () => {
    const harness = await makeHarness();

    await harness.dispatch(dispatchPayload('task-1', true));

    const checkpoints = opsOf(harness.events, WORKTREES_COMMAND_EVENT, 'checkpoint');
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]).toMatchObject({ taskId: WORKTREE_TASK_ID, label: '第 1 轮开始前' });
    const checkpointAt = harness.events.findIndex(
      (item) => item.event === WORKTREES_COMMAND_EVENT && item.payload['op'] === 'checkpoint',
    );
    const promptAt = harness.events.findIndex(
      (item) => item.event === ACP_COMMAND_EVENT && item.payload['op'] === 'prompt',
    );
    expect(promptAt).toBeGreaterThan(checkpointAt);
  });

  it('同一件活每发一轮话轮数就涨一，不同的活各记各的', async () => {
    const harness = await makeHarness();

    await harness.dispatch(dispatchPayload('task-1', true));
    await harness.dispatch(dispatchPayload('task-1', true));
    await harness.dispatch(dispatchPayload('task-2', true));

    expect(checkpointLabels(harness.events)).toEqual([
      '第 1 轮开始前',
      '第 2 轮开始前',
      '第 1 轮开始前',
    ]);
  });

  it('检查点没打上：发一条通知说没打上，话照常发', async () => {
    const harness = await makeHarness();

    await harness.dispatch(dispatchPayload('task-1', true));

    // 打不上也不挡活：worktrees 还没回帧，话已经发出去了。
    expect(opsOf(harness.events, ACP_COMMAND_EVENT, 'prompt')).toHaveLength(1);

    await harness.emit(WORKTREES_STATE_EVENT, {
      state: { op: 'checkpoint', errors: ['git 快照失败'] },
    });

    const failed = noticesOf(harness.events).filter((item) => item['kind'] === 'checkpoint_failed');
    expect(failed).toHaveLength(1);
    expect(String(failed[0]?.['message'])).toContain('第 1 轮开始前');
    expect(String(failed[0]?.['message'])).toContain('git 快照失败');
  });

  it('检查点打上了：回帧不产生通知', async () => {
    const harness = await makeHarness();

    await harness.dispatch(dispatchPayload('task-1', true));
    await harness.emit(WORKTREES_STATE_EVENT, { state: { op: 'checkpoint', errors: [] } });

    expect(
      noticesOf(harness.events).filter((item) => item['kind'] === 'checkpoint_failed'),
    ).toHaveLength(0);
  });

  it('不在工作副本里干活的成员不打点：话照发，没有 checkpoint 命令', async () => {
    const harness = await makeHarness();

    await harness.dispatch(dispatchPayload('task-plain', false));

    expect(opsOf(harness.events, WORKTREES_COMMAND_EVENT, 'checkpoint')).toHaveLength(0);
    expect(opsOf(harness.events, ACP_COMMAND_EVENT, 'prompt')).toHaveLength(1);
  });
});

describe('任务中心续聊发话', () => {
  it('退回续聊时带上任务号和工作副本路径，让发话方先打检查点', async () => {
    const center = createCenterService({ now: () => 1_000 });
    const prompts: Record<string, unknown>[] = [];
    let startedSessionId = '';
    const dispatcher = createCenterDispatcher({
      center: () => center,
      plan: () => ({ memberId: 'feng', model: 'm-main', fallbacks: [] }),
      freeSlots: () => 3,
      limitOf: () => 3,
      newSessionId: (memberId: string, taskId: string) => `center-${taskId}-${memberId}`,
      // 工作副本要带起点提交：派活规则不给起点提交就不开工（25e8a21 起），不补上这件根本派不出去。
      prepareWorkspace: () =>
        Promise.resolve({
          cwd: WORKTREE_PATH,
          worktreePath: WORKTREE_PATH,
          targetBranch: 'main',
          baseCommit: 'base-1',
        }),
      start: (config: Record<string, unknown>) => {
        startedSessionId = String(config['sessionId']);
      },
      prompt: (payload: Record<string, unknown>) => {
        prompts.push({ ...payload });
      },
      close: () => undefined,
      // 改了范围外的文件：交上去被退回，同一会话接着说。
      collectChanges: () => Promise.resolve({ changedFiles: ['package.json'] }),
      merge: () => Promise.resolve({ ok: true }),
      headOf: () => Promise.resolve('head-1'),
      snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
      paused: () => false,
      now: () => 1_000,
    });
    const published = center.publish(
      { role: 'scheduler', memberId: 'main-brain' },
      {
        dispatchNow: true,
        title: '改甲',
        goal: '甲能用',
        repoPath: 'D:/仓库',
        writeScope: ['src'],
        steps: ['改 src/a.ts'],
        verify: '跑单测',
      },
    );
    const taskId = String(published.task?.id);

    await dispatcher.tick();
    expect(startedSessionId).not.toBe('');
    dispatcher.onUpdate({ sessionId: startedSessionId, kind: 'message', round: 1, text: '改好了' });
    await dispatcher.onAttention({
      sessionId: startedSessionId,
      reason: 'completed',
      title: '',
      body: '',
    });

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ taskId, worktreePath: WORKTREE_PATH });
    expect(String(prompts[0]?.['text'])).toContain('退回');
  });
});

const WORKTREE_SESSION_ID = 'sess-wt-1';
const FOUND_CHECKPOINT = {
  op: 'findCheckpointForMessage',
  rows: [],
  errors: [],
  checkpointForMessage: { id: 'cp-1', label: '第 1 轮开始前', createdAt: 900 },
};
const CHECKPOINT_CREATED = {
  op: 'checkpoint',
  rows: [],
  errors: [],
  checkpoints: [{ id: 'cp-new', worktreeId: 'wt-1', label: '发这句之前', createdAt: 1_200 }],
};
const NO_CHECKPOINT_FOR_MESSAGE = {
  op: 'findCheckpointForMessage',
  rows: [],
  errors: [],
  checkpointForMessage: { reason: '这句之前没有恢复点' },
};
const CHECKPOINT_PREVIEW = {
  op: 'previewUndoCheckpoint',
  rows: [],
  errors: [],
  undoPreview: {
    checkpointId: 'cp-1',
    taskId: WORKTREE_TASK_ID,
    memberId: 'fake-member',
    label: '第 1 轮开始前',
    files: ['src/a.ts'],
    paths: ['D:/副本/center-task-1/src/a.ts'],
    requiresApproval: true,
    blocked: false,
    reason: '',
    expectedCurrentTree: 'tree-now',
    createdAt: 900,
  },
};
const CHECKPOINT_UNDONE = {
  op: 'undoCheckpoint',
  rows: [],
  errors: [],
  notice: '已回到恢复点：第 1 轮开始前，共撤回 1 个文件',
};

/** 在副本里干活的会话：先发一帧 session/env，派活才知道这个会话的工作目录。 */
async function worktreeSessionHarness(): Promise<Harness> {
  const harness = await makeHarness();
  await harness.emit(SESSION_ENV_EVENT, {
    sessionId: WORKTREE_SESSION_ID,
    memberId: 'fake-member',
    cwd: WORKTREE_PATH,
    model: 'm-main',
    permissionMode: 'edit',
    at: 1_000,
  });
  return harness;
}

/** 不在副本里干活、但工作目录知道的会话：退文件和查恢复点都要回「没用工作副本」这句。 */
async function plainSessionHarness(): Promise<Harness> {
  const harness = await makeHarness();
  await harness.emit(SESSION_ENV_EVENT, {
    sessionId: WORKTREE_SESSION_ID,
    memberId: 'fake-member',
    cwd: 'D:/仓库/主仓库',
    model: 'm-main',
    permissionMode: 'edit',
    at: 1_000,
  });
  return harness;
}

/** 工作副本那侧按命令名回帧：记下收到的命令，照剧本把状态发回去。 */
function answerWorktrees(
  harness: Harness,
  replies: Record<string, Record<string, unknown>>,
): string[] {
  const ops: string[] = [];
  harness.on(WORKTREES_COMMAND_EVENT, (payload) => {
    const op = String(payload['op']);
    ops.push(op);
    const state = replies[op];
    if (state === undefined) return;
    void harness.emit(WORKTREES_STATE_EVENT, { state });
  });
  return ops;
}

function restorePayload(): Record<string, unknown> {
  return {
    op: 'restoreWorktree',
    sessionId: WORKTREE_SESSION_ID,
    memberId: 'fake-member',
    messageId: 'msg-1',
    requestId: 'req-restore-1',
  };
}

describe('派活退回文件：按工作副本恢复点退文件', () => {
  it('会话没用工作副本：回「这个对话没用工作副本，不留恢复点」', async () => {
    const harness = await plainSessionHarness();
    const ops = answerWorktrees(harness, { findCheckpointForMessage: NO_CHECKPOINT_FOR_MESSAGE });

    const result = (await harness.command(restorePayload())) as Record<string, unknown>;

    expect(result).toEqual({ ok: false, reason: '没能退回文件：这个对话没用工作副本，不留恢复点' });
    expect(stateFrames(harness.events, 'restore')).toEqual([
      {
        requestId: 'req-restore-1',
        ok: false,
        reason: '没能退回文件：这个对话没用工作副本，不留恢复点',
        label: '',
      },
    ]);
    expect(ops).toEqual(['findCheckpointForMessage']);
    const sent = opsOf(harness.events, WORKTREES_COMMAND_EVENT, 'findCheckpointForMessage')[0];
    expect(sent).toMatchObject({ messageId: 'msg-1' });
    expect(sent?.['cwd']).toBeUndefined();
    expect(sent?.['worktreeId']).toBeUndefined();
  });

  it('会话工作目录也不知道：照 worktrees 回的原因写进「没能退回文件：」', async () => {
    const harness = await makeHarness();
    answerWorktrees(harness, { findCheckpointForMessage: NO_CHECKPOINT_FOR_MESSAGE });

    const result = (await harness.command(restorePayload())) as Record<string, unknown>;

    expect(result).toEqual({ ok: false, reason: '没能退回文件：这句之前没有恢复点' });
    const frames = stateFrames(harness.events, 'restore');
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ requestId: 'req-restore-1', ok: false });
    expect(frames[0]?.['reason']).toBe(result['reason']);
  });

  it('找到恢复点：依次发找、预览、撤回三条命令，回标签和打点时间', async () => {
    const harness = await worktreeSessionHarness();
    const ops = answerWorktrees(harness, {
      findCheckpointForMessage: FOUND_CHECKPOINT,
      previewUndoCheckpoint: CHECKPOINT_PREVIEW,
      undoCheckpoint: CHECKPOINT_UNDONE,
    });

    const result = (await harness.command(restorePayload())) as Record<string, unknown>;

    expect(result).toEqual({ ok: true, label: '第 1 轮开始前', createdAt: 900 });
    expect(stateFrames(harness.events, 'restore')).toEqual([
      { requestId: 'req-restore-1', ok: true, reason: '', label: '第 1 轮开始前' },
    ]);
    expect(ops).toEqual(['findCheckpointForMessage', 'previewUndoCheckpoint', 'undoCheckpoint']);
    const sent = opsOf(harness.events, WORKTREES_COMMAND_EVENT, 'findCheckpointForMessage')[0];
    expect(sent).toMatchObject({ messageId: 'msg-1' });
    expect(sent?.['cwd']).toBeUndefined();
    expect(sent?.['worktreeId']).toBeUndefined();
    expect(opsOf(harness.events, WORKTREES_COMMAND_EVENT, 'undoCheckpoint')[0]).toMatchObject({
      id: 'cp-1',
      expectedCurrentTree: 'tree-now',
    });
  });

  it('任一步回错：ok 为 false，reason 以「没能退回文件：」开头', async () => {
    const cases: {
      readonly replies: Record<string, Record<string, unknown>>;
      readonly contains: string;
      readonly ops: readonly string[];
    }[] = [
      {
        // 这句之前没打过点：停在找恢复点这一步。
        replies: {
          findCheckpointForMessage: {
            op: 'findCheckpointForMessage',
            rows: [],
            errors: [],
            checkpointForMessage: { reason: '这句之前没有恢复点' },
          },
        },
        contains: '没有恢复点',
        ops: ['findCheckpointForMessage'],
      },
      {
        // 预览被拒：不再往撤回走。
        replies: {
          findCheckpointForMessage: FOUND_CHECKPOINT,
          previewUndoCheckpoint: {
            op: 'previewUndoCheckpoint',
            rows: [],
            errors: ['恢复点超过 24 小时已经失效'],
          },
        },
        contains: '超过 24 小时',
        ops: ['findCheckpointForMessage', 'previewUndoCheckpoint'],
      },
      {
        // 审批没同意：撤回没做，回原因。
        replies: {
          findCheckpointForMessage: FOUND_CHECKPOINT,
          previewUndoCheckpoint: CHECKPOINT_PREVIEW,
          undoCheckpoint: {
            op: 'undoCheckpoint',
            rows: [],
            errors: [],
            notice: '没能撤回：审批没通过，文件保持原样',
          },
        },
        contains: '审批没通过',
        ops: ['findCheckpointForMessage', 'previewUndoCheckpoint', 'undoCheckpoint'],
      },
    ];

    for (const item of cases) {
      const harness = await worktreeSessionHarness();
      const ops = answerWorktrees(harness, item.replies);

      const result = (await harness.command(restorePayload())) as Record<string, unknown>;

      expect(result['ok']).toBe(false);
      expect(String(result['reason']).startsWith('没能退回文件：')).toBe(true);
      expect(String(result['reason'])).toContain(item.contains);
      const frames = stateFrames(harness.events, 'restore');
      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({ requestId: 'req-restore-1', ok: false });
      expect(frames[0]?.['reason']).toBe(result['reason']);
      expect(ops).toEqual([...item.ops]);
    }
  });
});

function findRestorePayload(): Record<string, unknown> {
  return {
    op: 'findRestorePoint',
    sessionId: WORKTREE_SESSION_ID,
    memberId: 'fake-member',
    messageId: 'msg-1',
    requestId: 'req-find-1',
  };
}

describe('派活查恢复点：只查这句能不能退', () => {
  it('会话没用工作副本：回「这个对话没用工作副本，不留恢复点」，不预览不撤回', async () => {
    const harness = await plainSessionHarness();
    const ops = answerWorktrees(harness, { findCheckpointForMessage: NO_CHECKPOINT_FOR_MESSAGE });

    const result = (await harness.command(findRestorePayload())) as Record<string, unknown>;

    expect(result).toEqual({ ok: false, reason: '这个对话没用工作副本，不留恢复点' });
    expect(stateFrames(harness.events, 'restorePoint')).toEqual([
      {
        requestId: 'req-find-1',
        ok: false,
        reason: '这个对话没用工作副本，不留恢复点',
        label: '',
        createdAt: 0,
      },
    ]);
    expect(ops).toEqual(['findCheckpointForMessage']);
    expect(opsOf(harness.events, WORKTREES_COMMAND_EVENT, 'previewUndoCheckpoint')).toHaveLength(0);
    expect(opsOf(harness.events, WORKTREES_COMMAND_EVENT, 'undoCheckpoint')).toHaveLength(0);
  });

  it('有恢复点：只发找恢复点一条命令，不预览不撤回', async () => {
    const harness = await worktreeSessionHarness();
    const ops = answerWorktrees(harness, { findCheckpointForMessage: FOUND_CHECKPOINT });

    const result = (await harness.command(findRestorePayload())) as Record<string, unknown>;

    expect(result).toEqual({ ok: true, label: '第 1 轮开始前', createdAt: 900 });
    expect(stateFrames(harness.events, 'restorePoint')).toEqual([
      {
        requestId: 'req-find-1',
        ok: true,
        reason: '',
        label: '第 1 轮开始前',
        createdAt: 900,
      },
    ]);
    expect(ops).toEqual(['findCheckpointForMessage']);
    const sent = opsOf(harness.events, WORKTREES_COMMAND_EVENT, 'findCheckpointForMessage')[0];
    expect(sent).toMatchObject({ messageId: 'msg-1' });
    expect(sent?.['cwd']).toBeUndefined();
    expect(sent?.['worktreeId']).toBeUndefined();
    expect(opsOf(harness.events, WORKTREES_COMMAND_EVENT, 'previewUndoCheckpoint')).toHaveLength(0);
    expect(opsOf(harness.events, WORKTREES_COMMAND_EVENT, 'undoCheckpoint')).toHaveLength(0);
  });

  it('会话工作目录也不知道：worktrees 回什么就带什么，不预览不撤回', async () => {
    const reasons = ['这句之前没有恢复点', '恢复点已超过 24 小时', '这个恢复点已经用过'];

    for (const reason of reasons) {
      const harness = await makeHarness();
      const ops = answerWorktrees(harness, {
        findCheckpointForMessage: {
          op: 'findCheckpointForMessage',
          rows: [],
          errors: [],
          checkpointForMessage: { reason },
        },
      });

      const result = (await harness.command(findRestorePayload())) as Record<string, unknown>;

      expect(result).toEqual({ ok: false, reason });
      const frames = stateFrames(harness.events, 'restorePoint');
      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({ requestId: 'req-find-1', ok: false, reason, createdAt: 0 });
      expect(ops).toEqual(['findCheckpointForMessage']);
    }
  });
});

function checkpointPayload(): Record<string, unknown> {
  return {
    op: 'checkpointForMessage',
    sessionId: WORKTREE_SESSION_ID,
    memberId: 'fake-member',
    messageId: 'msg-1',
    label: '发这句之前',
    requestId: 'req-checkpoint-1',
  };
}

/** dispatch/state 里带某个键的帧（restore、restorePoint、checkpoint），按发出顺序取。 */
function stateFrames(events: HarnessEvent[], key: string): Record<string, unknown>[] {
  return events
    .filter((item) => item.event === DISPATCH_STATE_EVENT)
    .map((item) => {
      const state = item.payload['state'];
      if (typeof state !== 'object' || state === null) return null;
      const frame = (state as Record<string, unknown>)[key];
      return typeof frame === 'object' && frame !== null
        ? (frame as Record<string, unknown>)
        : null;
    })
    .filter((frame): frame is Record<string, unknown> => frame !== null);
}

/** 回出去的 dispatch/state 里带 pending 帧的那几条：界面据此知道正在打点。 */
function pendingFrames(events: HarnessEvent[]): number {
  return stateFrames(events, 'checkpoint').filter((frame) => frame['pending'] === true).length;
}

describe('发话前给这句话钉恢复点：op checkpointForMessage', () => {
  it('不在工作副本里（会话还没起）：马上回原因，不发 worktrees 命令、也不回 pending', async () => {
    const harness = await makeHarness();

    const result = (await harness.command({
      op: 'checkpointForMessage',
      sessionId: 'sess-plain',
      memberId: 'fake-member',
      messageId: 'msg-1',
      label: '发这句之前',
      requestId: 'req-checkpoint-early',
    })) as Record<string, unknown>;

    expect(result).toEqual({ ok: false, reason: '这个对话没用工作副本，不留恢复点' });
    expect(stateFrames(harness.events, 'checkpoint')).toEqual([
      { requestId: 'req-checkpoint-early', ok: false, reason: '这个对话没用工作副本，不留恢复点' },
    ]);
    expect(harness.events.filter((item) => item.event === WORKTREES_COMMAND_EVENT)).toHaveLength(0);
    expect(pendingFrames(harness.events)).toBe(0);
  });

  it('会话在工作目录里但没用副本：同样马上回原因', async () => {
    const harness = await plainSessionHarness();

    const result = (await harness.command(checkpointPayload())) as Record<string, unknown>;

    expect(result).toEqual({ ok: false, reason: '这个对话没用工作副本，不留恢复点' });
    expect(stateFrames(harness.events, 'checkpoint')).toEqual([
      { requestId: 'req-checkpoint-1', ok: false, reason: '这个对话没用工作副本，不留恢复点' },
    ]);
    expect(harness.events.filter((item) => item.event === WORKTREES_COMMAND_EVENT)).toHaveLength(0);
  });

  it('在副本里：先回 pending 再发 checkpoint，回帧里取回恢复点编号', async () => {
    const harness = await worktreeSessionHarness();
    const ops = answerWorktrees(harness, { checkpoint: CHECKPOINT_CREATED });

    const result = (await harness.command(checkpointPayload())) as Record<string, unknown>;

    expect(result).toEqual({ ok: true, checkpointId: 'cp-new' });
    expect(ops).toEqual(['checkpoint']);
    expect(pendingFrames(harness.events)).toBe(1);
    expect(stateFrames(harness.events, 'checkpoint')).toEqual([
      { requestId: 'req-checkpoint-1', pending: true },
      { requestId: 'req-checkpoint-1', ok: true, checkpointId: 'cp-new' },
    ]);
    const pendingAt = harness.events.findIndex(
      (item) =>
        item.event === DISPATCH_STATE_EVENT &&
        typeof item.payload['state'] === 'object' &&
        item.payload['state'] !== null &&
        (
          (item.payload['state'] as Record<string, unknown>)['checkpoint'] as
            Record<string, unknown> | undefined
        )?.['pending'] === true,
    );
    const commandAt = harness.events.findIndex(
      (item) => item.event === WORKTREES_COMMAND_EVENT && item.payload['op'] === 'checkpoint',
    );
    expect(pendingAt).toBeGreaterThanOrEqual(0);
    expect(pendingAt).toBeLessThan(commandAt);
    expect(opsOf(harness.events, WORKTREES_COMMAND_EVENT, 'checkpoint')[0]).toMatchObject({
      id: 'wt-1',
      messageId: 'msg-1',
      label: '发这句之前',
    });
  });

  it('worktrees 回错：照实回原因', async () => {
    const harness = await worktreeSessionHarness();
    answerWorktrees(harness, {
      checkpoint: { op: 'checkpoint', rows: [], errors: ['git 快照失败'] },
    });

    const result = (await harness.command(checkpointPayload())) as Record<string, unknown>;

    expect(result).toEqual({ ok: false, reason: 'git 快照失败' });
    expect(stateFrames(harness.events, 'checkpoint')).toEqual([
      { requestId: 'req-checkpoint-1', pending: true },
      { requestId: 'req-checkpoint-1', ok: false, reason: 'git 快照失败' },
    ]);
  });

  it('worktrees 超时没回帧：等到点回没打上', async () => {
    const harness = await worktreeSessionHarness();

    const result = (await harness.command(checkpointPayload())) as Record<string, unknown>;

    expect(result['ok']).toBe(false);
    expect(String(result['reason'])).toContain('没回话');
    const frames = stateFrames(harness.events, 'checkpoint');
    expect(frames).toHaveLength(2);
    expect(frames[0]).toEqual({ requestId: 'req-checkpoint-1', pending: true });
    expect(frames[1]).toMatchObject({ requestId: 'req-checkpoint-1', ok: false });
    expect(String(frames[1]?.['reason'])).toContain('没回话');
  });
});
