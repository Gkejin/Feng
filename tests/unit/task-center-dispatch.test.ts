import { describe, expect, it } from 'vitest';
import {
  classifyFailure,
  createCenterDispatcher,
  draftPrompt,
  executorPrompt,
  integratePrompt,
  returnPrompt,
  stuckReasonOf,
} from '../../plugins/dispatch/center-dispatch.mjs';
import { statusEntries } from '../../plugins/dispatch/center-wiring.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';
import { createDispatchState, viewState } from '../../plugins/dispatch/state.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;

interface Started {
  config: Record<string, unknown>;
  prompt: string;
}

interface Plan {
  memberId: string;
  model?: string;
  fallbacks?: string[];
  mode?: string;
  drafters?: string[];
  integrator?: string;
}

function setup(
  options: {
    members?: string[];
    fallbacks?: string[];
    slots?: number;
    countStarted?: boolean;
    failStart?: boolean;
    /** 方案规则命中：几家出稿、一家整合。 */
    proposal?: { drafters: string[]; integrator: string };
    collect?: () => Promise<{
      changedFiles?: string[];
      artifacts?: Record<string, unknown>[];
      diffs?: Record<string, string>;
      error?: string;
      stuck?: boolean;
    }>;
  } = {},
) {
  let clock = 1_000;
  const center = createCenterService({ now: () => clock });
  const started: Started[] = [];
  /** 派活交出来的跳过记录（{ taskId, reason, at }）。 */
  const skippedRecords: { taskId: string; reason: string; at: number }[] = [];
  const prompts: { sessionId: string; text: string }[] = [];
  const closed: string[] = [];
  const merged: string[] = [];
  /** 交给工作副本插件并回的那几件：递过去的是整件任务，副本靠里面的工作副本路径认。 */
  const mergeTasks: { id: string; workspace?: { path?: string } }[] = [];
  const removedWorktrees: string[] = [];
  const mergeLog: number[] = [];
  let mergeActive = 0;
  let mergeRetryable = false;
  const members = options.members ?? ['feng', 'marvis'];
  let paused = false;
  let changes: string[] = ['src/a.ts'];
  let mergeError = '';
  const dispatcher = createCenterDispatcher({
    // 一拍起多件的既有断言与错开无关，这里关掉错开。
    staggerMs: 0,
    center: () => center,
    plan(
      _card: string,
      request: { memberId?: string; duty: Record<string, boolean> },
    ): Plan | null {
      if (options.proposal !== undefined && request.duty[options.proposal.integrator] !== false) {
        return {
          mode: 'proposal',
          memberId: options.proposal.integrator,
          drafters: options.proposal.drafters,
          integrator: options.proposal.integrator,
          fallbacks: [],
        };
      }
      const pick =
        request.memberId !== undefined && request.memberId !== ''
          ? request.memberId
          : members.find((id) => request.duty[id] !== false);
      return pick === undefined
        ? null
        : { memberId: pick, model: 'm-main', fallbacks: options.fallbacks ?? ['m-backup'] };
    },
    freeSlots: (memberId: string) =>
      options.countStarted === false
        ? (options.slots ?? 3)
        : (options.slots ?? 3) -
          started.filter((item) => item.config['memberId'] === memberId).length +
          closed.length,
    newSessionId: (memberId: string, taskId: string) => `${taskId}-${memberId}-${started.length}`,
    // 新接法：按任务编号调，编号直接用来拼副本路径。
    prepareWorkspace: (taskId: string) =>
      Promise.resolve({
        cwd: `D:/副本/${taskId}`,
        worktreePath: `D:/副本/${taskId}`,
        baseCommit: 'base-1',
      }),
    removeWorktree: (task: { id: string }) => {
      removedWorktrees.push(task.id);
      return Promise.resolve({ ok: true });
    },
    start: (config: Record<string, unknown>, prompt: string) => {
      if (options.failStart === true) throw new Error('spawn 失败');
      started.push({ config, prompt });
    },
    prompt: ({ sessionId, text }: { sessionId: string; text: string }) =>
      prompts.push({ sessionId, text }),
    close: ({ sessionId }: { sessionId: string }) => closed.push(sessionId),
    collectChanges: () => options.collect?.() ?? Promise.resolve({ changedFiles: changes }),
    merge: async (task: { id: string; workspace?: { path?: string } }) => {
      mergeActive += 1;
      mergeLog.push(mergeActive);
      await new Promise((resolve) => setTimeout(resolve, 2));
      mergeActive -= 1;
      merged.push(task.id);
      mergeTasks.push(task);
      return mergeError === ''
        ? { ok: true }
        : { ok: false, error: mergeError, retryable: mergeRetryable };
    },
    headOf: () => Promise.resolve('head-1'),
    snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
    limitOf: () => options.slots ?? 3,
    labelOf: (memberId: string) => ({ claude: 'Claude Code', feng: '风' })[memberId] ?? memberId,
    paused: () => paused,
    now: () => clock,
    recordSkipped: (entry: { taskId: string; reason: string; at: number }) =>
      skippedRecords.push(entry),
  });
  return {
    center,
    dispatcher,
    started,
    skipped: skippedRecords,
    prompts,
    closed,
    merged,
    mergeTasks,
    removedWorktrees,
    mergeLog,
    setChanges: (next: string[]) => {
      changes = next;
    },
    failMerge: (error: string) => {
      mergeError = error;
    },
    setMergeRetryable: (next: boolean) => {
      mergeRetryable = next;
    },
    pause: (next: boolean) => {
      paused = next;
    },
    tickClock: (ms: number) => {
      clock += ms;
    },
  };
}

function publish(env: ReturnType<typeof setup>, extra: Record<string, unknown> = {}) {
  const result = env.center.publish(scheduler, {
    dispatchNow: true,
    title: '改甲',
    goal: '甲能用',
    repoPath: 'D:/仓库',
    writeScope: ['src'],
    steps: ['改 src/a.ts'],
    verify: '跑单测',
    ...extra,
  });
  expect(result.error).toBe('');
  return result.task!.id;
}

async function reply(
  env: ReturnType<typeof setup>,
  sessionId: string,
  text: string,
  reason = 'completed',
) {
  env.dispatcher.onUpdate({ sessionId, kind: 'message', round: 1, text });
  await env.dispatcher.onAttention({ sessionId, reason, title: '', body: '' });
}

/** 会话被人叫停：停在原地，等接着做。 */
async function pauseSession(env: ReturnType<typeof setup>, sessionId: string) {
  await env.dispatcher.onAttention({
    sessionId,
    reason: 'aborted',
    title: '成员已暂停',
    body: '这一轮已停止',
  });
}

/** 会话进了等批准、等回答：没有期限之前一直挂在那儿占名额。 */
async function waitingSession(
  env: ReturnType<typeof setup>,
  sessionId: string,
  reason: 'waiting_approval' | 'waiting_answer',
) {
  await env.dispatcher.onAttention({ sessionId, reason, title: '', body: '' });
}

describe('任务中心派活', () => {
  it('能领的派给有空位的成员，撞文件的等着；任务卡、工作目录、辅助蜂群角色都带上', async () => {
    const env = setup();
    publish(env, { writeScope: ['src/a'] });
    publish(env, { writeScope: ['src/a/b.ts'] });
    // 派活程序双写：写范围是具体文件，fromDispatch 的件照常派。
    publish(env, { writeScope: ['docs/说明.md'], fromDispatch: true });
    await env.dispatcher.tick();
    expect(env.started.map((item) => item.config['title'])).toEqual(['改甲', '改甲']);
    expect(env.started[0]?.config).toMatchObject({
      memberId: 'feng',
      cwd: 'D:/副本/t1',
      model: 'm-main',
      mcpRole: 'executor',
    });
    expect(env.started[0]?.prompt).toContain('【任务中心】');
    expect(env.started[0]?.prompt).toContain('只改这些文件或目录：src/a');
    expect(env.center.view().tasks.find((task) => task.id === 't2')?.blocked).toContain('文件被');
  });

  it('界面发得粗的（待主助手拆）不自动派；主助手补全后照常派', async () => {
    const env = setup();
    const rough = env.center.publish({ role: 'user' }, { title: '改一下登录页' });
    expect(rough.error).toBe('');
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(0);
    expect(env.center.view().tasks[0]).toMatchObject({ status: 'open', needsSplit: true });
    const filled = env.center.edit(scheduler, {
      taskId: rough.task!.id,
      changes: {
        goal: '登录按钮点了有反应',
        steps: ['改 src/a.ts 的点击处理'],
        verify: '跑单测',
        writeScope: ['src/a.ts'],
      },
      note: '界面发得粗，拆细了',
    });
    expect(filled.error).toBe('');
    // 补全了也只排队：任务中心不自动派，用户点「派出」（界面走 release，经放回那条路进来）才派。
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(0);
    expect(env.center.act('requeue', { role: 'user' }, { taskId: rough.task!.id }).ok).toBe(true);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    expect(env.center.view().tasks[0]).toMatchObject({ status: 'claimed', needsSplit: false });
  });

  it('说完自动交：回复当做了什么；改了范围外的当场退回、同一会话接着改', async () => {
    const env = setup();
    publish(env, { writeScope: ['src/a.ts'] });
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    env.setChanges(['src/a.ts', 'package.json']);
    await reply(env, sessionId, '改好了，单测过了');
    expect(env.prompts).toHaveLength(1);
    expect(env.prompts[0]?.text).toContain('package.json');
    expect(env.center.view().tasks[0]?.status).toBe('claimed');
    env.setChanges(['src/a.ts']);
    env.dispatcher.onUpdate({ sessionId, kind: 'message', round: 2, text: '改回去了' });
    await env.dispatcher.onAttention({ sessionId, reason: 'completed' });
    expect(env.center.view().tasks[0]).toMatchObject({
      status: 'submitted',
      submission: { summary: '改回去了', changedFiles: ['src/a.ts'] },
    });
  });

  it('说完自动交：程序收集的产物和差异原样进入本次交付', async () => {
    const env = setup({
      collect: () =>
        Promise.resolve({
          changedFiles: ['src/a.ts', 'docs/交付.md'],
          artifacts: [
            {
              path: 'docs/交付.md',
              absolutePath: 'D:/副本/t1/docs/交付.md',
              type: '文档',
              description: '程序从工作目录收集的新文档',
            },
          ],
          diffs: { 'src/a.ts': '@@ -1 +1 @@\n-a\n+b' },
        }),
    });
    // 派活程序双写：写范围写到具体文件，fromDispatch 的件照常收产物。
    publish(env, { writeScope: ['src', 'docs/交付.md'], fromDispatch: true });
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await reply(env, sessionId, '改好了');
    expect(env.center.view().tasks[0]?.submission).toMatchObject({
      changedFiles: ['src/a.ts', 'docs/交付.md'],
      artifacts: [{ path: 'docs/交付.md', absolutePath: 'D:/副本/t1/docs/交付.md' }],
      diffs: { 'src/a.ts': '@@ -1 +1 @@\n-a\n+b' },
    });
  });

  it('回复里写「卡住：」就报卡住，交回调度并关掉会话', async () => {
    const env = setup();
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await reply(env, sessionId, '看了一圈。\n卡住：找不到 src/a.ts');
    expect(env.center.view().tasks[0]).toMatchObject({
      status: 'stuck',
      stuckReason: '找不到 src/a.ts',
    });
    expect(env.closed).toEqual([sessionId]);
  });

  it('额度用完：这件不再派给它，换下一个成员', async () => {
    const env = setup();
    publish(env);
    await env.dispatcher.tick();
    const first = String(env.started[0]?.config['sessionId']);
    await env.dispatcher.onAttention({
      sessionId: first,
      reason: 'aborted',
      title: '成员出错了',
      body: 'You have hit your usage limit',
    });
    expect(env.started).toHaveLength(2);
    expect(env.started[1]?.config['memberId']).toBe('marvis');
    expect(env.center.view().tasks[0]?.failures[0]).toMatchObject({
      memberId: 'feng',
      kind: 'quota',
      final: true,
    });
  });

  it('中途崩：同一个成员先换备用模型再试，备用用完换人', async () => {
    const env = setup({ fallbacks: ['m-backup'] });
    publish(env);
    await env.dispatcher.tick();
    const crash = async () => {
      const sessionId = String(env.started.at(-1)?.config['sessionId']);
      await env.dispatcher.onAttention({
        sessionId,
        reason: 'aborted',
        title: '成员出错了',
        body: 'boom',
      });
    };
    await crash();
    expect(env.started[1]?.config).toMatchObject({ memberId: 'feng', model: 'm-backup' });
    await crash();
    expect(env.started[2]?.config).toMatchObject({ memberId: 'marvis', model: 'm-main' });
  });

  it('验收没过：在原会话里接着说没过的原因和检查输出；通过了并回去、关会话', async () => {
    const env = setup();
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await reply(env, sessionId, '做完了');
    env.center.reject(scheduler, { taskId: 't1', reason: '单测没过', output: 'FAIL a.test.ts' });
    await env.dispatcher.onCenterChanged();
    expect(env.prompts.at(-1)).toMatchObject({ sessionId });
    expect(env.prompts.at(-1)?.text).toContain('FAIL a.test.ts');
    env.dispatcher.onUpdate({ sessionId, kind: 'message', round: 2, text: '修好了' });
    await env.dispatcher.onAttention({ sessionId, reason: 'completed' });
    env.center.accept(scheduler, { taskId: 't1' });
    await env.dispatcher.onCenterChanged();
    expect(env.merged).toEqual(['t1']);
    expect(env.closed).toEqual([sessionId]);
    expect(env.center.view().events.map((item) => item.kind)).toContain('merged');
  });

  it('通过了接着做后面那件：同一会话、同一份工作副本、从现在的提交算改动；没有可接的才关会话', async () => {
    const env = setup();
    publish(env);
    publish(env, { title: '改乙', writeScope: ['src/b'], dependsOn: ['t1'] });
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    const sessionId = String(env.started[0]?.config['sessionId']);
    await reply(env, sessionId, '甲做完了');
    env.center.accept(scheduler, { taskId: 't1' });
    await env.dispatcher.onCenterChanged();
    expect(env.merged).toEqual(['t1']);
    expect(env.closed).toEqual([]);
    expect(env.started).toHaveLength(1);
    expect(env.prompts.at(-1)).toMatchObject({ sessionId });
    expect(env.prompts.at(-1)?.text).toContain('上一件验收通过');
    expect(env.prompts.at(-1)?.text).toContain('改乙');
    const second = env.center.view().tasks.find((task) => task.id === 't2');
    expect(second?.claim).toMatchObject({ sessionId, worktreePath: 'D:/副本/t1' });
    expect(second?.workspace).toEqual({
      path: 'D:/副本/t1',
      baseCommit: 'head-1',
      targetBranch: '',
    });

    env.setChanges(['src/b/x.ts']);
    env.dispatcher.onUpdate({ sessionId, kind: 'message', round: 2, text: '乙做完了' });
    await env.dispatcher.onAttention({ sessionId, reason: 'completed' });
    expect(env.center.view().tasks.find((task) => task.id === 't2')?.status).toBe('submitted');
    env.center.accept(scheduler, { taskId: 't2' });
    await env.dispatcher.onCenterChanged();
    expect(env.merged).toEqual(['t1', 't2']);
    expect(env.closed).toEqual([sessionId]);
  });

  it('并回去没成：会话关掉不接下一件，后面那件等冲突解决', async () => {
    const env = setup();
    env.failMerge('冲突 src/a.ts');
    publish(env);
    publish(env, { title: '改乙', writeScope: ['src/b'], dependsOn: ['t1'] });
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await reply(env, sessionId, '甲做完了');
    env.center.accept(scheduler, { taskId: 't1' });
    await env.dispatcher.onCenterChanged();
    expect(env.closed).toEqual([sessionId]);
    const view = env.center.view();
    expect(view.tasks.find((task) => task.id === 't1')?.merge?.status).toBe('blocked');
    expect(view.tasks.find((task) => task.id === 't2')?.status).toBe('open');
    expect(env.started).toHaveLength(1);
  });

  it('验收合并成功后副本交给工作副本插件按撤销期删：这里不删；没并回的不标、不碰', async () => {
    const env = setup();
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await reply(env, sessionId, '做完了');
    env.center.accept(scheduler, { taskId: 't1' });
    await env.dispatcher.onCenterChanged();
    // 并成：连副本路径一起交给工作副本插件，那边标 merged 并记下时间，撤销期一过由它自动删。
    expect(env.mergeTasks.map((task) => task.workspace?.path)).toEqual(['D:/副本/t1']);
    expect(env.center.view().tasks.find((task) => task.id === 't1')?.merge).toMatchObject({
      status: 'merged',
      at: 1_000,
    });
    // 派活自己不删副本：撤销期内还得能撤。
    expect(env.removedWorktrees).toEqual([]);
  });

  it('并回没成、被挡的：不记已合并，也不碰副本', async () => {
    const env = setup();
    env.failMerge('冲突 src/a.ts');
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await reply(env, sessionId, '做完了');
    env.center.accept(scheduler, { taskId: 't1' });
    await env.dispatcher.onCenterChanged();
    const task = env.center.view().tasks.find((item) => item.id === 't1');
    expect(task?.merge).toMatchObject({ status: 'blocked', error: '冲突 src/a.ts' });
    // 没并成就不标已合并、也不删：副本原样留着等人定冲突。
    expect(task?.workspace?.path).toBe('D:/副本/t1');
    expect(env.removedWorktrees).toEqual([]);
  });

  it('同仓库两件一起验收：并回逐件串行，不叠着抢锁（L4）', async () => {
    const env = setup();
    publish(env);
    publish(env, { title: '改乙', writeScope: ['docs/b'] });
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(2);
    await reply(env, String(env.started[0]?.config['sessionId']), '做完了');
    env.setChanges(['docs/b/x.ts']);
    await reply(env, String(env.started[1]?.config['sessionId']), '做完了');
    expect(
      env.center
        .view()
        .tasks.map((t) => `${t.id}:${t.status}`)
        .join('|'),
    ).toBe('t1:submitted|t2:submitted');
    env.center.accept(scheduler, { taskId: 't1' });
    env.center.accept(scheduler, { taskId: 't2' });
    await env.dispatcher.onCenterChanged();
    expect(env.merged).toEqual(['t1', 't2']);
    // 两件先后进 merge，每次进去时前面那件已并完：没有叠着抢锁。
    expect(env.mergeLog).toEqual([1, 1]);
    expect(env.center.view().tasks.find((t) => t.id === 't1')?.merge?.status).toBe('merged');
    expect(env.center.view().tasks.find((t) => t.id === 't2')?.merge?.status).toBe('merged');
  });

  it('重派拿到干净工作副本：再派前先删掉上一任的，不让下一任继承半成品（M12）', async () => {
    const env = setup();
    publish(env);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    // 上一任做了一半、会话没了：放回队里重派。
    env.center.requeue({ role: 'dispatcher' }, { taskId: 't1', reason: '会话失联重派' });
    await env.dispatcher.onCenterChanged();
    expect(env.removedWorktrees).toContain('t1');
    expect(env.started).toHaveLength(2);
    expect(env.center.view().tasks.find((item) => item.id === 't1')?.status).toBe('claimed');
  });

  it('任务作废：当场清掉工作副本，不带改动的副本留在盘上（Z9）', async () => {
    const env = setup();
    publish(env);
    await env.dispatcher.tick();
    env.center.cancel(scheduler, { taskId: 't1', reason: '不用做了' });
    await env.dispatcher.onCenterChanged();
    expect(env.removedWorktrees).toContain('t1');
  });

  it('并回撞上瞬时错（锁）：按退避重试，不误报没并回；重试成功才算并回（Z7）', async () => {
    const env = setup();
    env.setMergeRetryable(true);
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await reply(env, sessionId, '做完了');
    env.center.accept(scheduler, { taskId: 't1' });
    env.failMerge('index.lock 被别的进程占着');
    await env.dispatcher.onCenterChanged();
    // 第一次撞锁：保持待并回，记一笔还得再试，不把下游放行。
    expect(env.center.view().tasks.find((task) => task.id === 't1')?.merge?.status).toBe('pending');
    expect(env.center.view().events.map((item) => item.kind)).toContain('merge_retry');
    // 锁没了：过了退避时间重试并回成功。
    env.tickClock(6_000);
    env.failMerge('');
    await env.dispatcher.onCenterChanged();
    expect(env.center.view().tasks.find((task) => task.id === 't1')?.merge?.status).toBe('merged');
    expect(env.center.view().events.map((item) => item.kind)).toContain('merged');
  });

  it('在做却没有会话跟着的（应用重启过）放回队里记中断了，不算失败、不自动重派；接着做才起新会话', async () => {
    const env = setup();
    publish(env);
    env.center.claim(
      { role: 'dispatcher' },
      { memberId: 'feng', sessionId: '旧会话', taskId: 't1' },
    );
    await env.dispatcher.tick();
    const task = env.center.view().tasks.find((item) => item.id === 't1');
    expect(task?.failures).toEqual([]);
    expect(task?.status).toBe('open');
    expect(task?.interrupted).not.toBeNull();
    expect(env.started).toHaveLength(0);
    expect(env.center.act('reassign', scheduler, { taskId: 't1' }).ok).toBe(true);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    expect(env.started[0]?.config['sessionId']).not.toBe('旧会话');
  });

  it('埋头调工具也算有动静，到点自动续租，不会被当成失联', async () => {
    const env = setup();
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    const before = env.center.view().tasks[0]?.claim?.leaseUntil ?? 0;
    env.tickClock(5 * 60_000);
    env.dispatcher.onUpdate({ sessionId, kind: 'tool_call', text: '' });
    expect(env.center.view().tasks[0]?.claim?.leaseUntil).toBeGreaterThan(before);
  });

  it('刚起的会话还没报上来也占名额，同一个成员不会一下派出超过上限', async () => {
    const env = setup({ members: ['feng'], slots: 1, countStarted: false });
    publish(env, { writeScope: ['a'] });
    publish(env, { writeScope: ['b'] });
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
  });

  it('名额满没派：记一件 slot_full；同任务同原因 10 分钟内只记一次，过了再记', async () => {
    const env = setup({ members: ['feng'], slots: 1 });
    publish(env, { writeScope: ['a'] });
    publish(env, { writeScope: ['b'] });
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    expect(env.skipped).toEqual([{ taskId: 't2', reason: 'slot_full', at: 1_000 }]);
    await env.dispatcher.tick();
    expect(env.skipped).toHaveLength(1);
    env.tickClock(10 * 60_000);
    await env.dispatcher.tick();
    expect(env.skipped.map((item) => item.taskId)).toEqual(['t2', 't2']);
  });

  it('写范围撞没派：记一件 scope_clash，不重复记', async () => {
    const env = setup();
    publish(env, { writeScope: ['src/a'] });
    publish(env, { writeScope: ['src/a'] });
    await env.dispatcher.tick();
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    expect(env.skipped).toEqual([{ taskId: 't2', reason: 'scope_clash', at: 1_000 }]);
  });

  it('没成员能接：记一件 no_member', async () => {
    const env = setup({ members: [] });
    publish(env);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(0);
    expect(env.skipped).toEqual([{ taskId: 't1', reason: 'no_member', at: 1_000 }]);
  });

  it('派活状态带跳过表：最多 50 条，新的在前', () => {
    const state = createDispatchState() as unknown as {
      skipped: { taskId: string; reason: string; at: number }[];
    };
    expect(viewState(state)['skipped']).toEqual([]);
    state.skipped = [{ taskId: 't9', reason: 'slot_full', at: 1_000 }];
    expect(viewState(state)['skipped']).toEqual([{ taskId: 't9', reason: 'slot_full', at: 1_000 }]);
    state.skipped = Array.from({ length: 60 }, (_, index) => ({
      taskId: `x${index}`,
      reason: 'no_member',
      at: 2_000 + index,
    }));
    const skipped = viewState(state)['skipped'] as {
      taskId: string;
      reason: string;
      at: number;
    }[];
    expect(skipped).toHaveLength(50);
    expect(skipped[0]).toMatchObject({ taskId: 'x0', reason: 'no_member' });
    expect(skipped[49]).toMatchObject({ taskId: 'x49' });
  });

  it('起会话半路出错：记成起不来、放开这件，不卡在「在做」里', async () => {
    const env = setup({ members: ['feng'], failStart: true });
    publish(env);
    await env.dispatcher.tick();
    const task = env.center.view().tasks[0];
    expect(task?.status).toBe('open');
    expect(task?.failures[0]).toMatchObject({ memberId: 'feng', kind: 'cannot_start' });
  });

  it('交的时候出错（存档写不进、git 卡住）：记成崩了、放掉会话，不挂在「在做」里', async () => {
    const env = setup({ members: ['feng'], collect: () => Promise.reject(new Error('git 卡住')) });
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await reply(env, sessionId, '做完了');
    const task = env.center.view().tasks[0];
    expect(task?.failures[0]).toMatchObject({ kind: 'crashed' });
    expect(task?.failures[0]?.message).toContain('git 卡住');
    expect(env.closed).toContain(sessionId);
  });

  it('只读的活往仓库里提交了：交回调度让人回退，不重派', async () => {
    const env = setup({
      members: ['feng'],
      collect: () => Promise.resolve({ error: '往仓库里提交了改动', stuck: true }),
    });
    publish(env, { writeScope: [], readOnly: true });
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await reply(env, sessionId, '看完了');
    const task = env.center.view().tasks[0];
    expect(task?.status).toBe('stuck');
    expect(task?.stuckReason).toContain('提交了改动');
    expect(task?.failures).toEqual([]);
  });

  it('被叫停的停在原地：派活替它续租不算失联，改了需求也不去催它', async () => {
    const env = setup({ members: ['feng'] });
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await env.dispatcher.onAttention({
      sessionId,
      reason: 'aborted',
      title: '成员已暂停',
      body: '这一轮已停止',
    });
    const lease = env.center.view().tasks[0]?.claim?.leaseUntil ?? 0;
    env.tickClock(5 * 60_000);
    await env.dispatcher.tick();
    expect(env.center.view().tasks[0]?.claim?.leaseUntil).toBeGreaterThan(lease);
    env.center.edit(scheduler, { taskId: 't1', changes: { verify: '再跑一遍' }, note: '加一步' });
    await env.dispatcher.onCenterChanged();
    expect(env.prompts).toHaveLength(0);
  });

  it('被叫停 29 分钟还替它续租：暂停的人可能还想接着做', async () => {
    const env = setup({ members: ['feng'] });
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await pauseSession(env, sessionId);
    const lease = env.center.view().tasks[0]?.claim?.leaseUntil ?? 0;
    env.tickClock(29 * 60_000);
    await env.dispatcher.tick();
    expect(env.center.view().tasks[0]?.claim?.leaseUntil ?? 0).toBeGreaterThan(lease);
    expect(env.center.view().tasks[0]?.failures).toEqual([]);
    expect(env.closed).toEqual([]);
  });

  it('被叫停 31 分钟不收：只报 watchAlert 请上级定夺，会话和现场都留着', async () => {
    const env = setup({ members: ['feng'], fallbacks: ['m-backup'] });
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await pauseSession(env, sessionId);
    // 先到 29 分钟：还在续租，租约没过期。
    env.tickClock(29 * 60_000);
    await env.dispatcher.tick();
    // 31 分钟：不再续租，只报上级，不收会话、不放回队里、不记失败。
    env.pause(true);
    env.tickClock(2 * 60_000);
    await env.dispatcher.tick();
    const task = env.center.view().tasks[0];
    expect(task?.status).toBe('claimed');
    expect(task?.claim?.sessionId).toBe(sessionId);
    // 叫停超期单列 paused_timeout，租约到期是 lease_expired：和任务中心看门狗一个叫法。
    expect(task?.claim?.watchAlert).toMatchObject({
      kind: 'paused_timeout',
      reason: 'paused_timeout',
    });
    expect(
      env.center
        .view()
        .events.some(
          (event) => event.kind === 'watch_alert' && event.text.includes('会话和工作副本都留着'),
        ),
    ).toBe(true);
    expect(task?.failures).toEqual([]);
    expect(env.closed).toEqual([]);
    // 开了自动派也不重派：会话还在，没放回队里。
    env.pause(false);
    await env.dispatcher.tick();
    expect(env.center.view().tasks[0]?.status).toBe('claimed');
    expect(env.started).toHaveLength(1);
  });

  it('等批准 1 小时 59 分不收：照常续租，不算失败', async () => {
    const env = setup({ members: ['feng'] });
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await waitingSession(env, sessionId, 'waiting_approval');
    const lease = env.center.view().tasks[0]?.claim?.leaseUntil ?? 0;
    env.tickClock(119 * 60_000);
    await env.dispatcher.tick();
    const task = env.center.view().tasks[0];
    expect(task?.status).toBe('claimed');
    expect(task?.failures).toEqual([]);
    expect(env.closed).toEqual([]);
    // 干等着也替它续租：不能因为没人答就当成失联，30 分钟就收走。
    expect(task?.claim?.leaseUntil ?? 0).toBeGreaterThan(lease);
  });

  it('等回答超过 2 小时不收：只报 watchAlert 请上级定夺，会话和现场都留着', async () => {
    const env = setup({ members: ['feng'], fallbacks: ['m-backup'] });
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await waitingSession(env, sessionId, 'waiting_answer');
    env.tickClock(119 * 60_000);
    await env.dispatcher.tick();
    expect(env.center.view().tasks[0]?.status).toBe('claimed');
    // 2 小时 1 分：先把自动派关掉，好看清有没有被放回队里。
    env.pause(true);
    env.tickClock(2 * 60_000);
    await env.dispatcher.tick();
    const task = env.center.view().tasks[0];
    expect(task?.status).toBe('claimed');
    expect(task?.claim?.sessionId).toBe(sessionId);
    expect(task?.claim?.watchAlert).toMatchObject({
      kind: 'waiting_timeout',
      reason: 'waiting_timeout',
    });
    expect(
      env.center
        .view()
        .events.some(
          (event) => event.kind === 'watch_alert' && event.text.includes('等批准或回答超过 2 小时'),
        ),
    ).toBe(true);
    expect(task?.failures).toEqual([]);
    expect(env.closed).toEqual([]);
    // 开了自动派也不重派：会话还在，没放回队里。
    env.pause(false);
    await env.dispatcher.tick();
    expect(env.center.view().tasks[0]?.status).toBe('claimed');
    expect(env.started).toHaveLength(1);
  });

  it('等着时有了动静重新计时：再等够 2 小时才报上级', async () => {
    const env = setup({ members: ['feng'] });
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await waitingSession(env, sessionId, 'waiting_approval');
    env.tickClock(90 * 60_000);
    // 用户批了、会话接着干活：动静把等待计时清零。
    env.dispatcher.onUpdate({ sessionId, kind: 'tool_call', text: '' });
    for (let round = 0; round < 3; round += 1) {
      env.tickClock(20 * 60_000);
      env.dispatcher.onAlive(sessionId);
      await env.dispatcher.tick();
    }
    // 从开始等算起已经 2 小时 30 分，但中途有了动静，不报等待超时预警。
    expect(env.center.view().tasks[0]?.status).toBe('claimed');
    expect(env.center.view().tasks[0]?.failures).toEqual([]);
    expect(env.center.view().tasks[0]?.claim?.watchAlert).toBeUndefined();
    // 又进了等回答：从这一刻重新算。
    await waitingSession(env, sessionId, 'waiting_answer');
    env.tickClock(119 * 60_000);
    await env.dispatcher.tick();
    expect(env.center.view().tasks[0]?.status).toBe('claimed');
    env.pause(true);
    env.tickClock(2 * 60_000);
    await env.dispatcher.tick();
    const task = env.center.view().tasks[0];
    expect(task?.status).toBe('claimed');
    expect(task?.claim?.watchAlert).toMatchObject({ kind: 'waiting_timeout' });
    expect(task?.failures).toEqual([]);
    expect(env.closed).toEqual([]);
  });

  it('会话失联（没再报活着）租约过期：只报 watchAlert 请上级定夺，会话和现场都留着', async () => {
    const env = setup({ members: ['feng'], fallbacks: ['m-backup'] });
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    env.tickClock(31 * 60_000);
    await env.dispatcher.tick();
    const task = env.center.view().tasks[0];
    expect(task?.status).toBe('claimed');
    expect(task?.claim?.sessionId).toBe(sessionId);
    expect(task?.claim?.watchAlert).toMatchObject({
      kind: 'lease_expired',
      reason: 'lease_expired',
    });
    expect(
      env.center
        .view()
        .events.some(
          (event) => event.kind === 'watch_alert' && event.text.includes('会话和工作副本都留着'),
        ),
    ).toBe(true);
    expect(task?.failures).toEqual([]);
    expect(env.closed).toEqual([]);
    expect(env.started).toHaveLength(1);
  });

  it('正常在做的照样续租：报着活着的会话不当失联', async () => {
    const env = setup({ members: ['feng'] });
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    for (let round = 0; round < 4; round += 1) {
      env.tickClock(10 * 60_000);
      env.dispatcher.onAlive(sessionId);
      await env.dispatcher.tick();
    }
    const task = env.center.view().tasks[0];
    expect(task?.status).toBe('claimed');
    expect(task?.failures).toEqual([]);
    expect(env.closed).toEqual([]);
    expect(env.started).toHaveLength(1);
  });

  it('需求改了：正在做的那个会话当场被告知新版本', async () => {
    const env = setup();
    publish(env);
    await env.dispatcher.tick();
    const sessionId = String(env.started[0]?.config['sessionId']);
    await reply(env, sessionId, '做完了');
    env.center.edit(scheduler, {
      taskId: 't1',
      changes: { verify: '再跑端到端' },
      note: '加端到端',
    });
    await env.dispatcher.onCenterChanged();
    expect(env.prompts.at(-1)?.text).toContain('加端到端');
  });

  it('暂停时不派；没有成员能接时不领', async () => {
    const env = setup({ members: [] });
    publish(env);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(0);
    expect(env.center.view().tasks[0]?.status).toBe('open');
    const paused = setup();
    paused.pause(true);
    publish(paused);
    await paused.dispatcher.tick();
    expect(paused.started).toHaveLength(0);
  });
});

describe('任务中心派活的小判断', () => {
  it('git 状态按 NUL 切：中文路径原样，改名两头都算', () => {
    expect(statusEntries(' M 数据/说明.md R  新/甲.ts 旧/甲.ts ?? 数据/新建.md ')).toEqual([
      { code: ' M', path: '数据/说明.md' },
      { code: 'R ', path: '新/甲.ts' },
      { code: 'R ', path: '旧/甲.ts', old: true },
      { code: '??', path: '数据/新建.md' },
    ]);
  });

  it('存档整份读不出来：任务中心不接改动、界面看得到原因；某几件读不出来：照常用，编号不再用', () => {
    const broken = createCenterService({
      store: {
        load: () => {
          throw new Error('库被占着');
        },
        recentEvents: () => [],
        save: () => undefined,
        appendEvents: () => undefined,
      },
    });
    expect(broken.view().storeProblem).toContain('库被占着');
    expect(broken.publish(scheduler, { dispatchNow: true, title: '甲' }).error).toContain(
      '先不接任何改动',
    );
    const partial = createCenterService({
      store: {
        load: () => ({ meta: null, tasks: [], skipped: ['t3'] }),
        recentEvents: () => [],
        save: () => undefined,
        appendEvents: () => undefined,
      },
    });
    expect(partial.view().storeProblem).toContain('t3');
    const metaBroken = createCenterService({
      store: {
        load: () => ({ meta: null, tasks: [], skipped: [], metaBroken: true }),
        recentEvents: () => [],
        save: () => undefined,
        appendEvents: () => undefined,
      },
    });
    expect(metaBroken.view().storeProblem).toContain('序号按已有任务接着排');
    const result = partial.publish(scheduler, {
      dispatchNow: true,
      title: '甲',
      goal: '甲能用',
      readOnly: true,
      steps: ['看'],
      verify: '说',
    });
    expect(result.task?.id).toBe('t4');
  });

  it('出错原因按文字分类', () => {
    expect(classifyFailure('成员出错了', 'Error: not logged in, please run /login')).toBe(
      'not_logged_in',
    );
    expect(classifyFailure('成员出错了', '429 rate limit exceeded')).toBe('quota');
    expect(classifyFailure('成员出错了', 'spawn claude ENOENT')).toBe('cannot_start');
    expect(classifyFailure('成员已暂停', '这一轮已停止。')).toBe('paused');
    expect(classifyFailure('成员停下了', '停止原因：max_tokens')).toBe('crashed');
  });

  it('卡住要单独一行开头写；列表、引用、加粗记号和「卡住了：」也认，「卡住：无」不算', () => {
    expect(stuckReasonOf('第一行\n  卡住：缺密钥\n')).toBe('缺密钥');
    expect(stuckReasonOf('我没有卡住：一切顺利')).toBe('');
    for (const line of [
      '**卡住：缺规格**',
      '- 卡住：缺规格',
      '> 卡住：缺规格',
      '1. 卡住了：缺规格',
      '**卡住**：缺规格',
      '- [ ] 卡住：缺规格',
    ]) {
      expect(stuckReasonOf(`做了一半\n${line}`)).toBe('缺规格');
    }
    expect(stuckReasonOf('已完成：改好了\n卡住：无')).toBe('');
    expect(executorPrompt('卡片')).toContain('卡住：原因');
    expect(returnPrompt('单测没过', '任务 t1：改甲')).toContain('任务 t1：改甲');
  });
});

describe('任务中心派活：方案并行稿', () => {
  const proposal = { drafters: ['claude', 'feng'], integrator: 'claude' };

  it('几家各出一份（出稿会话只出方案），稿齐了起整合会话；整合交上来的方案带着几份原稿', async () => {
    const env = setup({ proposal });
    const taskId = publish(env);
    await env.dispatcher.tick();
    expect(env.started.map((item) => item.config['memberId'])).toEqual(['claude', 'feng']);
    expect(env.started.every((item) => item.config['draft'] === true)).toBe(true);
    expect(env.started[0]?.prompt).toContain('只出方案，不动手改');
    expect(env.center.view().tasks[0]?.claim?.memberId).toBe('claude');
    expect(env.dispatcher.drafts.size).toBe(2);

    const [first, second] = env.started.map((item) => String(item.config['sessionId']));
    await reply(env, first!, '甲方案：先拆模块再改');
    expect(env.started).toHaveLength(2);
    await reply(env, second!, '乙方案：直接改一处');
    expect(env.closed).toEqual(expect.arrayContaining([first, second]));
    expect(env.started).toHaveLength(3);
    const integration = env.started[2]!;
    expect(integration.config['memberId']).toBe('claude');
    expect(integration.config['draft']).toBeUndefined();
    expect(integration.prompt).toContain('### Claude Code 的方案');
    expect(integration.prompt).toContain('甲方案：先拆模块再改');
    expect(integration.prompt).toContain('### 风 的方案');
    expect(integration.prompt).toContain('先把几份并排比一比');

    await reply(env, String(integration.config['sessionId']), '合成的方案：先拆模块，只改一处');
    const task = env.center.view().tasks.find((item) => item.id === taskId);
    expect(task?.status).toBe('submitted');
    expect(task?.submission?.summary).toBe('合成的方案：先拆模块，只改一处');
    expect(task?.submission?.drafts).toEqual([
      { memberId: 'claude', ok: true, text: '甲方案：先拆模块再改' },
      { memberId: 'feng', ok: true, text: '乙方案：直接改一处' },
    ]);
  });

  it('一家没出成照样整合、写明少了谁；几家都没出成就记失败交回', async () => {
    const env = setup({ proposal });
    publish(env);
    await env.dispatcher.tick();
    const [first, second] = env.started.map((item) => String(item.config['sessionId']));
    await env.dispatcher.onAttention({
      sessionId: first,
      reason: 'aborted',
      title: '成员出错了',
      body: '进程退出',
    });
    await reply(env, second!, '卡住：看不到仓库');
    // 记成整合那家的失败；下一轮它被排除，规则退回普通派活换人做。
    expect(env.started).toHaveLength(3);
    expect(env.started[2]?.config['draft']).toBeUndefined();
    expect(env.started[2]?.config['memberId']).toBe('feng');
    const failed = env.center.view().tasks[0]!;
    expect(failed.failures[0]).toMatchObject({ memberId: 'claude', kind: 'crashed' });
    expect(String(failed.failures[0]?.message)).toContain('几家都没能出方案');

    const again = setup({ proposal });
    again.center.publish(scheduler, {
      dispatchNow: true,
      title: '改乙',
      goal: '乙能用',
      repoPath: 'D:/仓库',
      writeScope: ['src'],
      steps: ['改 src/b.ts'],
      verify: '跑单测',
    });
    await again.dispatcher.tick();
    const [a, b] = again.started.map((item) => String(item.config['sessionId']));
    await again.dispatcher.onAttention({
      sessionId: a,
      reason: 'aborted',
      title: '出错',
      body: '起不来',
    });
    await reply(again, b!, '只有这一份方案');
    expect(again.started).toHaveLength(3);
    expect(again.started[2]?.prompt).toContain('### Claude Code 没能出方案');
    expect(again.started[2]?.prompt).toContain('只有这一份方案');
  });

  it('出稿时这件被作废：出稿会话都关掉，不再整合', async () => {
    const env = setup({ proposal });
    const taskId = publish(env);
    await env.dispatcher.tick();
    const ids = env.started.map((item) => String(item.config['sessionId']));
    expect(env.center.cancel(scheduler, { taskId, reason: '不要了' }).error).toBe('');
    await env.dispatcher.onCenterChanged();
    expect(env.closed).toEqual(expect.arrayContaining(ids));
    expect(env.dispatcher.drafts.size).toBe(0);
    await reply(env, ids[0]!, '晚到的方案');
    expect(env.started).toHaveLength(2);
  });

  it('出稿和整合的话：出稿只出方案、要写清代价和怎么验；整合先并排比、再合成', () => {
    const draft = draftPrompt('任务卡正文');
    expect(draft).toContain('任务卡正文');
    expect(draft).toContain('只出方案，不改任何文件');
    expect(draft).toContain('风险和代价');
    const merged = integratePrompt('任务卡正文', [
      { label: '风', ok: true, text: '甲' },
      { label: 'Claude Code', ok: false, text: '起不来' },
    ]);
    expect(merged.indexOf('任务卡正文')).toBeLessThan(merged.indexOf('### 风 的方案'));
    expect(merged).toContain('### Claude Code 没能出方案');
    expect(merged).toContain('列成一张表');
  });
});
