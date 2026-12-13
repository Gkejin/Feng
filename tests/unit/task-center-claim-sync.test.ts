// 覆盖：plugins/task-board、plugins/dispatch（领活回执、直写同步、领活重试）
/**
 * 领活的四条路（内置派活、派满风/风命令行、MCP task_start、直写桥）最后都落在同一件事上：
 * 把「谁在做这件」写进任务库，并让运行中的中心和界面立刻看得见。这里钉住三处：
 * 1) 回执按请求编号各认各的：别的命令刚把 lastResult 换掉时，命令行不会把别人的结果当成自己的；
 * 2) 直写桥写进库的领取，运行中的中心在界面查一次快照时就推出去，不用等下一轮 10 秒重读；
 * 3) 同一个人同一个会话重发同一条领活照样算成功，不把活退回排队中。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
} from '@earendil-works/pi-ai';
import { claim, createCenter, type CenterTask } from '../../plugins/task-board/center.mjs';
import { runCli, type Settings } from '../../apps/风/src/cli.ts';

const NOW = 1_700_000_000_000;

/** 造一件任务的快照：状态机要用的字段给全。 */
function record(
  id: string,
  status: CenterTask['status'],
  extra: Partial<CenterTask> = {},
): CenterTask {
  return {
    id,
    parentId: '',
    title: `任务 ${id}`,
    goal: `做完 ${id}`,
    repoPath: '',
    writeScope: [],
    readOnly: false,
    steps: [`改 ${id}`],
    verify: '跑相关单测',
    stopWhen: '',
    notes: '',
    dependsOn: [],
    order: Number(id.replace('t', '')),
    pinnedMember: '',
    sessionPolicy: 'auto',
    taskType: '功能',
    version: 0,
    versionNote: '',
    attempt: 0,
    failures: [],
    claim: null,
    lastMemberId: '',
    lastSessionId: '',
    submission: null,
    review: null,
    stuckReason: '',
    cancelReason: '',
    createdAt: NOW,
    updatedAt: NOW,
    startedAt: null,
    finishedAt: null,
    segmentStartedAt: null,
    activeMs: 0,
    usage: {
      input: 0,
      contextSize: 0,
      cost: 0,
      currency: '',
      tokenReported: false,
      costReported: false,
      estimated: false,
    },
    status,
    ...extra,
  };
}

const DISPATCHER = { role: 'dispatcher' as const, memberId: 'dispatch' };

describe('重发同一条领活算成功', () => {
  it('同人同会话再领同一件：回成功、不记第二条事件、代际号不变', () => {
    const center = createCenter({ tasks: [record('t1', 'open')] });
    const input = { memberId: 'feng', sessionId: 's1', taskId: 't1' };
    const first = claim(center, DISPATCHER, input, NOW);
    const again = claim(center, DISPATCHER, input, NOW + 1_000);

    expect(first.ok).toBe(true);
    expect(again.ok).toBe(true);
    // 重发不重复记「谁领走」，界面事件表不留两条。
    expect(again.events).toEqual([]);
    expect(again.task?.status).toBe('claimed');
    expect(again.task?.claim?.memberId).toBe('feng');
    expect(again.task?.claim?.claimEpoch).toBe(first.task?.claim?.claimEpoch);
  });

  it('换一个会话再领已经被人领的那件：照旧回领不了，不抢别人的活', () => {
    const center = createCenter({ tasks: [record('t1', 'open')] });
    claim(center, DISPATCHER, { memberId: 'feng', sessionId: 's1', taskId: 't1' }, NOW);
    const other = claim(
      center,
      DISPATCHER,
      { memberId: 'feng', sessionId: 's2', taskId: 't1' },
      NOW + 1_000,
    );
    expect(other.ok).toBe(false);
  });
});

interface EmittedState {
  state: { center: { tasks: Record<string, unknown>[]; lastResult: unknown; results?: unknown } };
}

type Handler = (payload: unknown) => void;

const serverUrl = new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href;
const { default: applyServer } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
};

/**
 * 一份内存版任务库：load 带行版本（真实存档也是按 rev 判变没变），save 照写库的样子落下来，
 * writeDirect 单独用来模拟直写桥绕开插件进程改库。
 */
function memoryStore(initial: CenterTask[]) {
  const tasks = new Map<string, CenterTask>(initial.map((task) => [task.id, { ...task }]));
  const revs = new Map<string, number>(initial.map((task) => [task.id, 1]));
  let metaRev = 1;
  const events: Record<string, unknown>[] = [];
  return {
    store: {
      load: () => ({
        meta: null,
        tasks: [...tasks.values()].map((task) => ({ ...task })),
        taskRevs: Object.fromEntries(revs),
        metaRev,
        skipped: [],
      }),
      recentEvents: () => events,
      save: (changed: CenterTask[], _meta: unknown, incoming: Record<string, unknown>[]) => {
        for (const task of changed) {
          tasks.set(task.id, task);
          revs.set(task.id, (revs.get(task.id) ?? 0) + 1);
        }
        metaRev += 1;
        events.push(...incoming);
        return { ok: true };
      },
    },
    /** 直写桥：不进插件进程，直接照存档的写法换掉一件，rev 跟着加一。 */
    writeDirect(task: CenterTask) {
      tasks.set(task.id, { ...task });
      revs.set(task.id, (revs.get(task.id) ?? 0) + 1);
    },
  };
}

function setupServer(store: Record<string, unknown>) {
  const states: EmittedState[] = [];
  let handler: Handler = () => undefined;
  const ctx = {
    on(event: string, listener: Handler) {
      if (event === 'task-board/command') handler = listener;
      return () => undefined;
    },
    emit(event: string, payload: EmittedState) {
      if (event === 'task-board/state') states.push(payload);
    },
    effect(fn: () => (() => void) | void) {
      fn();
    },
    fs: () => undefined,
    'settings:service': { all: () => ({ values: {} }) },
    'task-center:store': store,
  };
  const resources = {
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: () => ({ dispose: () => undefined }),
    },
  };
  void applyServer(ctx, resources);
  return {
    send: (payload: Record<string, unknown>) => handler(payload),
    states,
    lastCenter: () => states.at(-1)!.state.center,
  };
}

describe('回执按请求编号各认各的', () => {
  it('并发两条命令：lastResult 只留最后一条，results 里两条都在', () => {
    const { store } = memoryStore([record('t1', 'open')]);
    const h = setupServer(store);

    // 第一条办不成（找不到这件），第二条是只读快照：界面的查询随时会插在领活后面。
    h.send({
      op: 'center',
      action: 'startBySelf',
      requestId: 'cmd-a',
      actor: { role: 'scheduler', memberId: 'main' },
      input: { taskId: 't404' },
    });
    h.send({
      op: 'center',
      action: 'state',
      requestId: 'cmd-b',
      actor: { role: 'scheduler', memberId: 'main' },
      input: {},
    });

    const results = h.lastCenter().results as Record<string, Record<string, unknown>>;
    expect((h.lastCenter().lastResult as Record<string, unknown>)['requestId']).toBe('cmd-b');
    // 只看 lastResult 的话，第一条会读到别人的成功；按编号翻 results 才认得到自己那条。
    expect(results['cmd-a']?.['ok']).toBe(false);
    expect(results['cmd-b']?.['ok']).toBe(true);
  });
});

describe('直写库里的领取，运行中的中心当场推出去', () => {
  it('直写桥改了库：界面查一次快照就带着领活人和进行中状态，不用等 10 秒重读', () => {
    const task = record('t1', 'open');
    const made = memoryStore([task]);
    const h = setupServer(made.store);
    // 起插件时这一件还在排队中。
    expect((h.lastCenter().tasks[0]?.['status'] as string) ?? '').not.toBe('claimed');

    made.writeDirect({
      ...task,
      status: 'claimed',
      claim: {
        memberId: 'feng',
        sessionId: 's1',
        bySelf: true,
        claimEpoch: 1,
        version: 0,
        claimedAt: NOW,
        leaseUntil: NOW + 3_600_000,
        model: '',
        worktreePath: '',
      },
      lastMemberId: 'feng',
      startedAt: NOW,
    });

    h.send({ op: 'state' });
    const shown = h.lastCenter().tasks.find((item) => item['id'] === 't1');
    expect(shown?.['status']).toBe('claimed');
    expect((shown?.['claim'] as Record<string, unknown>)['memberId']).toBe('feng');
  });
});

// ---------- 风命令行：认到别人的回执也不当成自己的 ----------

const settings: Settings = {
  模型: {
    服务: 'magpie',
    接口: 'anthropic-messages',
    地址: 'http://127.0.0.1:3425',
    模型名: 'group/group',
    密钥: 'test-key-not-real',
    上下文窗口: 200000,
    单次最多输出: 32000,
  },
  工具: {},
};

function message(text: string): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'anthropic-messages',
    provider: 'magpie',
    model: 'group/group',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
  };
}

function streamOf(reply: string): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: 'start', partial: message('') });
    stream.push({ type: 'done', reason: 'stop', message: message(reply) });
  });
  return stream;
}

interface Receipt {
  requestId: string;
  ok: boolean;
  error: string;
}

/** 回一份状态：results 里放自己这条，lastResult 放别人那条（并发的查询/别的成员刚写下的）。 */
function stateReply(own: Receipt, foreign: Receipt | null): unknown {
  return {
    states: {
      'task-board/state': {
        state: {
          center: {
            lastResult: foreign ?? own,
            results: { [own.requestId]: own },
          },
        },
      },
    },
  };
}

/**
 * 假的任务中心桥：开工这条按 plan 依次回（可以第一次说库忙、第二次说领上了），
 * 其它动作一律回自己的成功回执。communications 记下每条动作。
 */
function fakeBridge(plan: { starts: { ok: boolean; error: string }[]; foreign?: Receipt }) {
  const sent: { action: string; requestId: string }[] = [];
  let startIndex = 0;
  return {
    sent,
    sendCommand(command: unknown): Promise<unknown> {
      const payload = (command as { payload: { action: string; requestId: string } }).payload;
      sent.push({ action: payload.action, requestId: payload.requestId });
      if (payload.action !== 'startBySelf') {
        return Promise.resolve(
          stateReply({ requestId: payload.requestId, ok: true, error: '' }, null),
        );
      }
      const step = plan.starts[Math.min(startIndex, plan.starts.length - 1)];
      startIndex += 1;
      const own = { requestId: payload.requestId, ok: step?.ok === true, error: step?.error ?? '' };
      return Promise.resolve(stateReply(own, plan.foreign ?? null));
    },
  };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

/** 会话记录放系统临时目录，跑完整份删掉：不在用户盘上散落文件。 */
function tempSessionsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-claim-sync-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runWithTask(bridge: unknown, log: string[]) {
  const sessionsDir = tempSessionsDir();
  return runCli(
    { task: '改一行', taskId: 't12', who: '小风' },
    {
      settings,
      streamFn: () => streamOf('状态：做完，改好了'),
      sessionsDir,
      log: (line) => log.push(line),
      taskBridge: bridge as never,
      gitRun: () => Promise.resolve(undefined),
    },
  );
}

describe('风命令行领活认自己那条回执', () => {
  it('自己那条领不上、lastResult 是别人的成功：不当作领上，直接退出', async () => {
    const bridge = fakeBridge({
      starts: [{ ok: false, error: '这件是「进行中」（feng），不能接' }],
      foreign: { requestId: 'center-state-1', ok: true, error: '' },
    });
    const log: string[] = [];
    const code = await runWithTask(bridge, log);

    expect(code).toBe(1);
    expect(bridge.sent.map((item) => item.action)).toEqual(['startBySelf']);
    expect(log.join('\n')).toContain('不能接');
  });

  it('自己那条领上了、lastResult 是别人的失败：照常开工并交回', async () => {
    const bridge = fakeBridge({
      starts: [{ ok: true, error: '' }],
      foreign: { requestId: 'center-state-1', ok: false, error: '别处刚改过这件，请重试' },
    });
    const log: string[] = [];
    const code = await runWithTask(bridge, log);

    expect(code).toBe(0);
    const sentActions = bridge.sent.map((item) => item.action);
    // 执行阶段夹零或多条 heartbeat 心跳；去掉后仍严格是领活 → 交回，首尾不变，全走同一条桥。
    const nonHeartbeat = sentActions.filter((a) => a !== 'heartbeat');
    expect(nonHeartbeat).toEqual(['startBySelf', 'submit']);
    expect(sentActions[0]).toBe('startBySelf');
    expect(sentActions[sentActions.length - 1]).toBe('submit');
  });

  it('任务库这会儿忙：等半拍重发同一条领活，第二次领上了照常开工', async () => {
    const bridge = fakeBridge({
      starts: [
        { ok: false, error: '任务没存进任务库（库被占），这次动作没算，请稍后再试' },
        { ok: true, error: '' },
      ],
    });
    const log: string[] = [];
    const code = await runWithTask(bridge, log);

    expect(code).toBe(0);
    expect(bridge.sent.filter((item) => item.action === 'startBySelf')).toHaveLength(2);
  });
});
